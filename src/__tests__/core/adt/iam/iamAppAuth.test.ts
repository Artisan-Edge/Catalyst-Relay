/**
 * Unit Tests for IAM app authorizations and restriction types — read, match, append (add-only), the
 * proposal pass (new types added, flags it sets turned on, never off) and the read-back check
 *
 * Fixtures were captured on Madiba-Cloud-Dev (ZAO, 2026-12-02): sia6-auth-none / sia6-auth-bukrs are
 * apps without and with a hand-made authorization; sia6-auth-saved is what SAP stored for a minimal PUT.
 */

import { describe, it, expect } from 'bun:test';
import { applyIamAppChanges, parseIamApp, saveIamAppChanges } from '../../../../core/adt/iam/app';
import { checkIamAuthorization, hasIamAuthorization } from '../../../../core/adt/iam/appAuthorizations';
import type { IamAuthObjectDetail } from '../../../../core/adt/iam/appAuthorizations';
import type { IamAppAuthorization } from '../../../../core/adt/iam/types';
import { createIamApp } from '../../../../client/methods/iam/createIamApp';
import { fixture, IAM, LOCK, recorder, STATE, xml } from './iamTestKit';
import type { Call, Reply } from './iamTestKit';

const WANTED: IamAppAuthorization = { authObject: 'F_BKPF_BUK', openFields: ['BUKRS'], fixedValues: [{ field: 'ACTVT', value: '03' }] };
const DETAIL: IamAuthObjectDetail = { authObject: 'F_BKPF_BUK', instanceId: '0001', fields: ['BUKRS', 'ACTVT'] };
const BUKRS_PROPOSED = { id: 'BUKRS', text: 'Company Code', writeAccess: false, readAccess: true, f4Access: false };
const Q21 = 'ZSNAP_F70S_Q21_EXT';
const Q01 = 'ZSNAP_F70S_Q01_EXT';
const EXISTING_UUID = 'FA163E40067D1FD1B9878C0449793BDD';

// <commonAuthorization:name>inner</commonAuthorization:name>, self-closing when inner is ''
const a = (name: string, inner = ''): string => inner ? `<commonAuthorization:${name}>${inner}</commonAuthorization:${name}>` : `<commonAuthorization:${name}/>`;
const value = (field: string, low: string): string => a('value', a('field', field) + a('status', 'U') + a('fieldValues', a('fieldValue', a('lowValue', low) + a('highValue'))));
const authItem = (id: string, actvt: string): string => a('authItem', a('authObjectInstID', id) + a('authObject', 'F_BKPF_BUK') + a('status', 'U') + a('values', value('BUKRS', '') + value('ACTVT', actvt)));
const ADDED_AUTH = a('auth', a('authObject', 'F_BKPF_BUK') + a('status', 'U') + a('authItems', authItem('0001', '03')));
const WERKS_RESTRICTION = a('restriction', a('id', 'WERKS') + a('text', 'Plant') + a('writeAccess', 'false') + a('readAccess', 'true') + a('f4Access', 'false'));

// A proposal listing the restriction types after BUKRS too
const proposalWith = (extra: string): string => fixture('sia6-restriction-proposal.xml').replace('</commonAuthorization:restrictions>', `${extra}</commonAuthorization:restrictions>`);
const proposedWhenAuthorized = (doc: string): string => doc.includes('<commonAuthorization:authObject>F_BKPF_BUK') ? fixture('sia6-restriction-proposal.xml') : fixture('sia6-restriction-proposal-empty.xml');

// Value help (F4) on company code. Not probed on SAP: assumes the proposal sets f4Access once an ACTVT F4 instance is saved.
const WANTED_F4: IamAppAuthorization = { ...WANTED, fixedValues: [{ field: 'ACTVT', value: 'F4' }] };
const BUKRS_F4_PROPOSED = { ...BUKRS_PROPOSED, f4Access: true };
const F4_TRUE = a('f4Access', 'true');
const F4_FALSE = a('f4Access', 'false');
const proposedWithF4 = (doc: string): string => doc.includes(a('lowValue', 'F4')) ? fixture('sia6-restriction-proposal.xml').replace(F4_FALSE, F4_TRUE) : proposedWhenAuthorized(doc);
// The Q01 app as deployed before value help: BUKRS read-only
const READ_ONLY_APP = fixture('sia6-auth-bukrs.xml').replace(F4_TRUE, F4_FALSE);
const withF4Instance = (doc: string): string => doc.replace('</commonAuthorization:authItem></commonAuthorization:authItems>', `</commonAuthorization:authItem>${authItem('0002', 'F4')}</commonAuthorization:authItems>`);

interface EndpointOptions {
    /** The proposal for the current document (default: BUKRS once the app has F_BKPF_BUK) */
    proposal?: (doc: string) => string;
    /** What SAP stores for a PUT body (default: the body) */
    store?: (body: string) => string;
    /** The auth/detail response (default: the F_BKPF_BUK fixture) */
    detail?: string;
}

// SIA6 double with authorization lookups: auth/detail, restriction proposal, LOCK/UNLOCK, PUT replaces the document.
function authEndpoint(initial: string, options: EndpointOptions = {}): (call: Call) => Reply {
    let document = initial;
    const proposal = options.proposal ?? proposedWhenAuthorized;
    const store = options.store ?? ((body: string): string => body);
    return (call) => {
        if (call.path.endsWith('/sia6/auth/detail')) return xml(options.detail ?? fixture('sia6-authdetail.xml'));
        if (call.path.endsWith('/sia6/restrictionType/proposal')) return xml(proposal(document));
        if (call.params?.['_action'] === 'LOCK') return xml(LOCK);
        if (call.params?.['_action'] === 'UNLOCK') return xml('');
        if (call.method === 'PUT') {
            document = store(call.body ?? '');
            return xml(document);
        }
        if (call.method === 'GET') return xml(document);
        return xml('');
    };
}

// "METHOD path-below-iam [action]" per call
const trace = (calls: Call[]): string[] => calls.map(call => [call.method, call.path.replace(IAM, ''), call.params?.['_action'] ?? ''].join(' ').trim());

describe('IAM app authorizations (read)', () => {
    it('reads a hand-made authorization and restriction type', () => {
        const [app, error] = parseIamApp(fixture('sia6-auth-bukrs.xml'), Q01);

        expect(error).toBeNull();
        expect(app?.authorizations).toEqual([{
            authObject: 'F_BKPF_BUK',
            instanceId: '0001',
            fields: [{ field: 'BUKRS', ranges: [] }, { field: 'ACTVT', ranges: [{ low: '03', high: '' }] }],
        }]);
        expect(app?.restrictions).toEqual([{ id: 'BUKRS', text: 'Company Code', writeAccess: false, readAccess: true, f4Access: true }]);
    });

    it('reads an app without either as empty', () => {
        const [app] = parseIamApp(fixture('sia6-auth-none.xml'), Q21);

        expect(app?.authorizations).toEqual([]);
        expect(app?.restrictions).toEqual([]);
    });

    it('matches the requested authorization on the hand-made and the SAP-stored shape only', () => {
        const [handMade] = parseIamApp(fixture('sia6-auth-bukrs.xml'), Q01);
        const [stored] = parseIamApp(fixture('sia6-auth-saved.xml'), 'ZSNAP_PROBE_EXT');

        expect(hasIamAuthorization(handMade!.authorizations, WANTED)).toBe(true);
        expect(hasIamAuthorization(stored!.authorizations, { ...WANTED, authObject: 'f_bkpf_buk' })).toBe(true);
        expect(hasIamAuthorization(handMade!.authorizations, { ...WANTED, fixedValues: [{ field: 'ACTVT', value: '02' }] })).toBe(false);
        expect(hasIamAuthorization(handMade!.authorizations, { ...WANTED, openFields: ['BUKRS', 'GSBER'] })).toBe(false);
        expect(hasIamAuthorization(handMade!.authorizations, { ...WANTED, authObject: 'F_BKPF_KOA' })).toBe(false);
    });
});

describe('IAM app authorizations (apply)', () => {
    it('appends the auth element to an app without one and keeps the rest', () => {
        const [body, error] = applyIamAppChanges(fixture('sia6-auth-none.xml'), { authorizations: [WANTED] }, { authDetails: [DETAIL] });

        expect(error).toBeNull();
        expect(body).toContain(`<commonAuthorization:auths xmlns:commonAuthorization="http://www.sap.com/aps/common/authorization">${ADDED_AUTH}</commonAuthorization:auths>`);
        expect(body).toContain('<commonAuthorization:restrictions xmlns:commonAuthorization="http://www.sap.com/aps/common/authorization"/>');
        expect(body).toContain('<sia6:relServiceName>ZSNAP_F70_SB</sia6:relServiceName>');
        expect(body).not.toContain('atom:link');
    });

    it('adds another instance of an object already on the app without touching the existing one', () => {
        const [body, error] = applyIamAppChanges(fixture('sia6-auth-bukrs.xml'), { authorizations: [{ ...WANTED, fixedValues: [{ field: 'ACTVT', value: '02' }] }] }, { authDetails: [DETAIL] });

        expect(error).toBeNull();
        expect(body?.match(/<commonAuthorization:auth>/g)).toHaveLength(1);
        expect(body).toContain(`${a('authObjectInstUUID', EXISTING_UUID)}</commonAuthorization:authItem>${authItem('0002', '02')}</commonAuthorization:authItems>`);
    });

    it('appends restriction types as given', () => {
        const [body] = applyIamAppChanges(fixture('sia6-auth-none.xml'), {}, { restrictions: [BUKRS_PROPOSED] });

        expect(body).toContain(a('restriction', a('id', 'BUKRS') + a('text', 'Company Code') + a('writeAccess', 'false') + a('readAccess', 'true') + a('f4Access', 'false')));
    });

    it('sets the flags of a restriction type already in the document, keeping its id and text', () => {
        const [body, error] = applyIamAppChanges(READ_ONLY_APP, {}, { restrictionFlags: [BUKRS_F4_PROPOSED] });

        expect(error).toBeNull();
        expect(body).toContain(a('restriction', a('id', 'BUKRS') + a('text', 'Company Code') + a('writeAccess', 'false') + a('readAccess', 'true') + F4_TRUE));
        expect(body?.match(/<commonAuthorization:restriction>/g)).toHaveLength(1);
    });

    it('refuses to set the flags of a restriction type the document lacks', () => {
        const [, error] = applyIamAppChanges(fixture('sia6-auth-none.xml'), {}, { restrictionFlags: [BUKRS_F4_PROPOSED] });

        expect(error?.message).toBe('IAM app document has no restriction type BUKRS to update');
    });

    it('needs the object detail of each authorization', () => {
        const [, error] = applyIamAppChanges(fixture('sia6-auth-none.xml'), { authorizations: [WANTED] });

        expect(error?.message).toBe('No detail of authorization object F_BKPF_BUK to build it from');
    });
});

describe('checkIamAuthorization', () => {
    it('refuses a field the object does not have', () => {
        const [, error] = checkIamAuthorization({ ...WANTED, openFields: ['BUKRS', 'WERKS'] }, DETAIL);

        expect(error?.message).toBe('Authorization object F_BKPF_BUK has no field WERKS (its fields: BUKRS, ACTVT)');
    });

    it('refuses a field that is both open and fixed', () => {
        const [, error] = checkIamAuthorization({ ...WANTED, openFields: ['BUKRS', 'ACTVT'] }, DETAIL);

        expect(error?.message).toContain('names field ACTVT more than once');
    });
});

describe('saveIamAppChanges with authorizations', () => {
    it('adds the authorization, then the proposed restriction type, and reads back both', async () => {
        const { requestor, calls } = recorder(authEndpoint(fixture('sia6-auth-none.xml')));

        const [result, error] = await saveIamAppChanges(requestor, Q21, { authorizations: [WANTED] }, 'TR1');

        expect(error).toBeNull();
        expect(result).toEqual({
            saved: true, services: [], previousUi5AppId: null, migrated: false,
            authorizationsAdded: [WANTED], fieldsLeftOpen: [], authorizationsNotRequested: [], restrictionsAdded: [BUKRS_PROPOSED], restrictionsUpdated: [], restrictionsNotProposed: [],
        });
        const app = '/sia6/zsnap_f70s_q21_ext';
        expect(trace(calls)).toEqual([
            `GET ${app}`,
            `POST ${app} LOCK`, `GET ${app}`, 'GET /sia6/auth/detail', `PUT ${app}`, `POST ${app} UNLOCK`,
            'GET /sia6/restrictionType/proposal',
            `POST ${app} LOCK`, `GET ${app}`, `PUT ${app}`, `POST ${app} UNLOCK`,
            `GET ${app}`,
        ]);
        expect(calls[3]!.params).toEqual({ authObject: 'F_BKPF_BUK', wbObjectName: Q21 });
        expect(calls[3]!.headers?.['Accept']).toBe('application/vnd.sap.adt.aps.common.authdetail+xml');
        expect(calls[6]!.params).toEqual({ appName: Q21 });
        expect(calls[6]!.headers?.['Accept']).toBe('application/vnd.sap.adt.sia6.restrictiontypeproposal+xml');
        expect(calls[4]!.params).toEqual({ lockHandle: 'H1', corrNr: 'TR1' });
        expect(calls[4]!.body).toContain(ADDED_AUTH);
        expect(calls[9]!.body).toContain(ADDED_AUTH);
        expect(calls[9]!.body).toContain('<commonAuthorization:id>BUKRS</commonAuthorization:id>');
    });

    it('writes a field the request did not name empty and reports it', async () => {
        const gsber = a('field', a('value', 'GSBER') + a('description', 'Business Area') + a('isActvt', 'false'));
        const detail = fixture('sia6-authdetail.xml').replace('</commonAuthorization:fields>', `${gsber}</commonAuthorization:fields>`);
        const { requestor, calls } = recorder(authEndpoint(fixture('sia6-auth-none.xml'), { detail }));

        const [result, error] = await saveIamAppChanges(requestor, Q21, { authorizations: [WANTED] });

        expect(error).toBeNull();
        expect(result?.authorizationsAdded).toEqual([WANTED]);
        expect(result?.fieldsLeftOpen).toEqual([{ authObject: 'F_BKPF_BUK', fields: ['GSBER'] }]);
        expect(calls.find(call => call.method === 'PUT')!.body).toContain(`${value('ACTVT', '03')}${value('GSBER', '')}</commonAuthorization:values>`);
    });

    it('changes nothing on an app that already has the authorization and restriction type', async () => {
        const { requestor, calls } = recorder(authEndpoint(fixture('sia6-auth-bukrs.xml')));

        const [result, error] = await saveIamAppChanges(requestor, Q01, { authorizations: [WANTED] });

        expect(error).toBeNull();
        expect(result).toEqual({
            saved: false, services: [], previousUi5AppId: null, migrated: false,
            authorizationsAdded: [], fieldsLeftOpen: [], authorizationsNotRequested: [], restrictionsAdded: [], restrictionsUpdated: [], restrictionsNotProposed: [],
        });
        expect(trace(calls)).toEqual(['GET /sia6/zsnap_f70s_q01_ext', 'GET /sia6/restrictionType/proposal']);
    });

    it('adds the value help instance, then turns on the f4 flag the proposal sets on the existing restriction type', async () => {
        const { requestor, calls } = recorder(authEndpoint(READ_ONLY_APP, { proposal: proposedWithF4 }));

        const [result, error] = await saveIamAppChanges(requestor, Q01, { authorizations: [WANTED, WANTED_F4] });

        expect(error).toBeNull();
        expect(result).toMatchObject({ saved: true, authorizationsAdded: [WANTED_F4], restrictionsAdded: [], restrictionsUpdated: [BUKRS_F4_PROPOSED], restrictionsNotProposed: [] });
        const app = '/sia6/zsnap_f70s_q01_ext';
        expect(trace(calls)).toEqual([
            `GET ${app}`,
            `POST ${app} LOCK`, `GET ${app}`, 'GET /sia6/auth/detail', `PUT ${app}`, `POST ${app} UNLOCK`,
            'GET /sia6/restrictionType/proposal',
            `POST ${app} LOCK`, `GET ${app}`, `PUT ${app}`, `POST ${app} UNLOCK`,
            `GET ${app}`,
        ]);
        const puts = calls.filter(call => call.method === 'PUT');
        expect(puts[0]!.body).toContain(authItem('0002', 'F4'));
        expect(puts[0]!.body).toContain(F4_FALSE);
        expect(puts[1]!.body).toContain(a('restriction', a('id', 'BUKRS') + a('text', 'Company Code') + a('writeAccess', 'false') + a('readAccess', 'true') + F4_TRUE));
        expect(puts[1]!.body?.match(/<commonAuthorization:id>BUKRS</g)).toHaveLength(1);
    });

    it('turns on a proposed flag on an app that has every authorization, saving only the restriction type', async () => {
        const { requestor, calls } = recorder(authEndpoint(withF4Instance(READ_ONLY_APP), { proposal: proposedWithF4 }));

        const [result, error] = await saveIamAppChanges(requestor, Q01, { authorizations: [WANTED, WANTED_F4] });

        expect(error).toBeNull();
        expect(result).toMatchObject({ saved: true, authorizationsAdded: [], restrictionsAdded: [], restrictionsUpdated: [BUKRS_F4_PROPOSED] });
        const app = '/sia6/zsnap_f70s_q01_ext';
        expect(trace(calls)).toEqual([
            `GET ${app}`, 'GET /sia6/restrictionType/proposal',
            `POST ${app} LOCK`, `GET ${app}`, `PUT ${app}`, `POST ${app} UNLOCK`,
            `GET ${app}`,
        ]);
    });

    it('never turns a flag off and does not save when the proposal sets no flag the app lacks', async () => {
        const { requestor, calls } = recorder(authEndpoint(withF4Instance(fixture('sia6-auth-bukrs.xml'))));

        const [result, error] = await saveIamAppChanges(requestor, Q01, { authorizations: [WANTED, WANTED_F4] });

        expect(error).toBeNull();
        expect(result).toMatchObject({ saved: false, restrictionsAdded: [], restrictionsUpdated: [] });
        expect(calls.some(call => call.method === 'PUT' || call.params?.['_action'] === 'LOCK')).toBe(false);
    });

    it('fails when SAP does not keep a flag turned on', async () => {
        const keepF4Off = (body: string): string => body.replaceAll(F4_TRUE, F4_FALSE);
        const { requestor } = recorder(authEndpoint(withF4Instance(READ_ONLY_APP), { proposal: proposedWithF4, store: keepF4Off }));

        const [, error] = await saveIamAppChanges(requestor, Q01, { authorizations: [WANTED, WANTED_F4] });

        expect(error?.message).toBe(`IAM app ${Q01} was saved, but SAP did not keep f4Access on restriction type BUKRS`);
    });

    it('keeps and reports authorizations and restriction types it was not asked for', async () => {
        const withWerks = fixture('sia6-auth-bukrs.xml').replace('</commonAuthorization:restriction></commonAuthorization:restrictions>', `</commonAuthorization:restriction>${WERKS_RESTRICTION}</commonAuthorization:restrictions>`);
        const { requestor, calls } = recorder(authEndpoint(withWerks));
        const change: IamAppAuthorization = { ...WANTED, fixedValues: [{ field: 'ACTVT', value: '02' }] };

        const [result, error] = await saveIamAppChanges(requestor, Q01, { authorizations: [change] });

        expect(error).toBeNull();
        expect(result?.authorizationsAdded).toEqual([change]);
        expect(result?.authorizationsNotRequested).toEqual([{ authObject: 'F_BKPF_BUK', instanceId: '0001', fields: [{ field: 'BUKRS', ranges: [] }, { field: 'ACTVT', ranges: [{ low: '03', high: '' }] }] }]);
        expect(result?.restrictionsAdded).toEqual([]);
        expect(result?.restrictionsNotProposed).toEqual([{ id: 'WERKS', text: 'Plant', writeAccess: false, readAccess: true, f4Access: false }]);
        const puts = calls.filter(call => call.method === 'PUT');
        expect(puts).toHaveLength(1);
        expect(puts[0]!.body).toContain(a('authObjectInstUUID', EXISTING_UUID));
        expect(puts[0]!.body).toContain(authItem('0002', '02'));
        expect(puts[0]!.body).toContain(WERKS_RESTRICTION);
    });

    it('adds only proposed restriction types the app lacks and leaves existing flags alone', async () => {
        const gsber = a('restriction', a('id', 'GSBER') + a('text', 'Business Area') + a('writeAccess', 'false') + a('readAccess', 'true') + a('f4Access', 'false'));
        const { requestor, calls } = recorder(authEndpoint(fixture('sia6-auth-bukrs.xml'), { proposal: () => proposalWith(gsber) }));

        const [result, error] = await saveIamAppChanges(requestor, Q01, { authorizations: [WANTED] });

        expect(error).toBeNull();
        expect(result?.restrictionsAdded).toEqual([{ id: 'GSBER', text: 'Business Area', writeAccess: false, readAccess: true, f4Access: false }]);
        expect(result?.restrictionsUpdated).toEqual([]);
        const put = calls.find(call => call.method === 'PUT')!;
        expect(put.body).toContain(`${a('f4Access', 'true')}</commonAuthorization:restriction>${gsber}</commonAuthorization:restrictions>`);
        expect(put.body?.match(/<commonAuthorization:id>BUKRS</g)).toHaveLength(1);
    });

    it('fails on a field the object does not have, without saving', async () => {
        const { requestor, calls } = recorder(authEndpoint(fixture('sia6-auth-none.xml')));

        const [, error] = await saveIamAppChanges(requestor, Q21, { authorizations: [{ authObject: 'F_BKPF_BUK', openFields: ['WERKS'], fixedValues: [] }] });

        expect(error?.message).toBe('Authorization object F_BKPF_BUK has no field WERKS (its fields: BUKRS, ACTVT)');
        expect(calls.some(call => call.method === 'PUT')).toBe(false);
        expect(calls.at(-1)!.params).toMatchObject({ _action: 'UNLOCK' });
    });

    it('fails when SAP drops a restriction type on save', async () => {
        const dropRestrictions = (body: string): string => body.replace(/<commonAuthorization:restriction>[\s\S]*?<\/commonAuthorization:restriction>/g, '');
        const { requestor } = recorder(authEndpoint(fixture('sia6-auth-none.xml'), { store: dropRestrictions }));

        const [, error] = await saveIamAppChanges(requestor, Q21, { authorizations: [WANTED] });

        expect(error?.message).toBe(`IAM app ${Q21} was saved, but SAP did not keep restriction type BUKRS`);
    });

    it('fails when SAP drops an authorization on save', async () => {
        const dropAuths = (body: string): string => body.replace(/<commonAuthorization:auth>[\s\S]*<\/commonAuthorization:auth>/, '');
        const { requestor, calls } = recorder(authEndpoint(fixture('sia6-auth-none.xml'), { store: dropAuths }));

        const [, error] = await saveIamAppChanges(requestor, Q21, { authorizations: [WANTED] });

        expect(error?.message).toBe(`IAM app ${Q21} was saved, but SAP did not keep authorization F_BKPF_BUK`);
        expect(calls.filter(call => call.method === 'PUT')).toHaveLength(1);
    });
});

describe('createIamApp with authorizations', () => {
    const base = { appName: Q21, packageName: 'ZSNAP_F70', description: 'Open Item Compact Journal', services: [], publish: false };
    const options = { ...base, authorizations: [WANTED] };

    it('adds the authorization and restriction type, then finds both on a re-run', async () => {
        const { requestor, calls } = recorder(authEndpoint(fixture('sia6-auth-none.xml')));

        const [first, firstErr] = await createIamApp(STATE, requestor, options);

        expect(firstErr).toBeNull();
        expect(first).toMatchObject({
            changed: true, authorizationsAdded: [WANTED], fieldsLeftOpen: [], authorizationsNotRequested: [], restrictionsAdded: [BUKRS_PROPOSED], restrictionsUpdated: [], restrictionsNotProposed: [],
            steps: { create: 'SKIPPED', services: 'SKIPPED', ui5AppId: 'SKIPPED', migration: 'SKIPPED', authorizations: 'DONE', restrictions: 'DONE', publish: 'SKIPPED' },
        });

        const firstCalls = calls.length;
        const [second, secondErr] = await createIamApp(STATE, requestor, options);

        expect(secondErr).toBeNull();
        expect(second).toMatchObject({ changed: false, authorizationsAdded: [], restrictionsAdded: [], steps: { authorizations: 'SKIPPED', restrictions: 'SKIPPED' } });
        expect(calls.slice(firstCalls).some(call => call.method === 'PUT' || call.params?.['_action'] === 'LOCK')).toBe(false);
    });

    it('reports an upgraded restriction type as a restrictions step, then finds it on a re-run', async () => {
        const { requestor, calls } = recorder(authEndpoint(withF4Instance(READ_ONLY_APP), { proposal: proposedWithF4 }));
        const upgrade = { ...base, appName: Q01, authorizations: [WANTED, WANTED_F4] };

        const [first, firstErr] = await createIamApp(STATE, requestor, upgrade);

        expect(firstErr).toBeNull();
        expect(first).toMatchObject({ changed: true, restrictionsAdded: [], restrictionsUpdated: [BUKRS_F4_PROPOSED], steps: { authorizations: 'SKIPPED', restrictions: 'DONE' } });

        const firstCalls = calls.length;
        const [second, secondErr] = await createIamApp(STATE, requestor, upgrade);

        expect(secondErr).toBeNull();
        expect(second).toMatchObject({ changed: false, restrictionsUpdated: [], steps: { restrictions: 'SKIPPED' } });
        expect(calls.slice(firstCalls).some(call => call.method === 'PUT' || call.params?.['_action'] === 'LOCK')).toBe(false);
    });

    it('looks up nothing when no authorizations are asked for', async () => {
        const { requestor, calls } = recorder(authEndpoint(fixture('sia6-auth-bukrs.xml')));

        const [result, error] = await createIamApp(STATE, requestor, { ...base, appName: Q01 });

        expect(error).toBeNull();
        expect(result).toMatchObject({ changed: false, authorizationsNotRequested: [], restrictionsNotProposed: [] });
        expect(trace(calls)).toEqual(['GET /sia6/zsnap_f70s_q01_ext']);
    });
});
