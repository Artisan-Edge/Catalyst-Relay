/**
 * Unit Tests for communication scenarios (SCO1): parse, apply changes, resolve bindings, publish, ensure
 *
 * Fixtures were captured on Madiba-Cloud-Dev (2608).
 */

import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect } from 'bun:test';
import { parseCommScenario, buildScenarioDocument } from '../../../../core/adt/com/scenario';
import { applyCommScenarioChanges } from '../../../../core/adt/com/save';
import { inboundServiceIdOf, resolveBindingInboundService } from '../../../../core/adt/com/inboundService';
import { publishCommScenario } from '../../../../core/adt/com/publish';
import { publishingStatusText } from '../../../../core/adt/iam/publish';
import { ensureCommScenario } from '../../../../client/methods/com/ensureCommScenario';
import type { ServiceBindingInfo } from '../../../../core/adt';
import { LOCK, NO_WAIT, STATE, recorder, xml, type Call, type Reply } from '../iam/iamTestKit';

const FIXTURES = path.join(import.meta.dir, '../../../fixtures/com');
const fixture = (name: string): string => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const COM = '/sap/bc/adt/aps/cloud/com';
const sco2 = (id: string, type: string): string => `<?xml version="1.0" encoding="utf-8"?><sco2:sco2 xmlns:sco2="http://www.sap.com/com/sco2" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="${id}"><sco2:content><sco2:id>${id}</sco2:id><sco2:type>${type}</sco2:type></sco2:content></sco2:sco2>`;
const binding = (name: string, version: 'V4' | 'V2', published = true): string => `<?xml version="1.0" encoding="utf-8"?><srvb:serviceBinding xmlns:srvb="http://www.sap.com/adt/ddic/ServiceBindings" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:name="${name}" adtcore:description="d" srvb:published="${published}" srvb:bindingCreated="true"><adtcore:packageRef adtcore:name="ZBEACON"/><srvb:services srvb:name="${name}"><srvb:content srvb:version="0001" srvb:releaseState="NOT_RELEASED"><srvb:serviceDefinition adtcore:name="${name}"/></srvb:content></srvb:services><srvb:binding srvb:type="ODATA" srvb:version="${version}" srvb:category="1"><srvb:implementation adtcore:name=""/></srvb:binding></srvb:serviceBinding>`;
const info = (name: string, odataVersion: string): ServiceBindingInfo => ({ name, description: '', packageName: 'ZBEACON', serviceName: name, serviceDefinition: name, serviceVersion: '0001', bindingType: 'ODATA', odataVersion, category: 'WEB_API', published: true, active: true, releaseState: 'NOT_RELEASED' });

describe('parseCommScenario', () => {
    it('reads ZBEACON_COM: settings, auth methods, services with their bindings, publish status', () => {
        const [scenario, error] = parseCommScenario(fixture('sco1-zbeacon-com.xml'), 'ZBEACON_COM');

        expect(error).toBeNull();
        expect(scenario?.packageName).toBe('ZBEACON');
        expect(scenario?.scopeDependent).toBe(false);
        expect(scenario?.allowedInstances).toBe('1');
        expect(scenario?.inboundAuth).toEqual({ basic: true, x509: true, oauth2: true });
        expect(scenario?.published).toBe(true);
        expect(scenario?.inboundServices).toHaveLength(8);
        expect(scenario?.inboundServices.at(-1)).toEqual({ inboundId: '0008', ibsId: 'ZBEACON_G_RAPBINDING_0001_G4BA', ibsType: 'G4BA', typeText: 'OData V4', binding: 'ZBEACON_G_RAPBINDING' });
    });

    it('refuses a document that is not a scenario (e.g. a logon page)', () => {
        const [, error] = parseCommScenario('<html><body>logon</body></html>', 'X');
        expect(error?.message).toContain('not a communication scenario document');
    });
});

describe('applyCommScenarioChanges', () => {
    const fresh = buildScenarioDocument('ZTEST_COM', 'ZBEACON', 'Test', false);

    it('turns on OAuth 2.0 and appends numbered rows with only the fields SAP needs', () => {
        const [applied, error] = applyCommScenarioChanges(fresh, 'ZTEST_COM', { oauth: true, addServices: [{ ibsId: 'ZB_0001_G4BA', ibsType: 'G4BA', binding: 'ZB' }, { ibsId: 'ZC_IWSG', ibsType: 'IWSG', binding: 'ZC' }] });

        expect(error).toBeNull();
        expect(applied?.result.settingsChanged).toEqual(['oauth2']);
        expect(applied?.result.servicesAdded.map(s => s.inboundId)).toEqual(['0001', '0002']);
        const [after] = parseCommScenario(applied!.body!, 'ZTEST_COM');
        expect(after?.inboundAuth.oauth2).toBe(true);
        expect(after?.inboundServices.map(s => [s.ibsId, s.ibsType, s.binding])).toEqual([['ZB_0001_G4BA', 'G4BA', 'ZB'], ['ZC_IWSG', 'IWSG', 'ZC']]);
    });

    it('returns no body when everything is already in place', () => {
        const [applied] = applyCommScenarioChanges(fixture('sco1-zbeacon-com.xml'), 'ZBEACON_COM', { oauth: true, addServices: [{ ibsId: 'ZBEACON_F70_ODATA_IWSG', ibsType: 'IWSG', binding: 'ZBEACON_F70_ODATA' }] });
        expect(applied?.body).toBeNull();
    });

    it('removes only the rows asked for, numbers new rows after the highest left, and drops atom links', () => {
        const [applied] = applyCommScenarioChanges(fixture('sco1-zbeacon-com.xml'), 'ZBEACON_COM', { removeServices: ['ZBEACON_F45_ODATA_IWSG'], addServices: [{ ibsId: 'ZBEACON_F71_ODATA_IWSG', ibsType: 'IWSG', binding: 'ZBEACON_F71_ODATA' }] });

        expect(applied?.result.servicesRemoved.map(s => s.ibsId)).toEqual(['ZBEACON_F45_ODATA_IWSG']);
        expect(applied?.result.servicesAdded[0]?.inboundId).toBe('0009');
        expect(applied?.body).not.toContain('atom:link');
        const [after] = parseCommScenario(applied!.body!, 'ZBEACON_COM');
        expect(after?.inboundServices).toHaveLength(8);
        expect(after?.inboundServices.some(s => s.ibsId === 'ZBEACON_F45_ODATA_IWSG')).toBe(false);
    });
});

describe('resolveBindingInboundService', () => {
    it('derives the inbound service ID of V4 and V2 bindings', () => {
        expect(inboundServiceIdOf(info('zbeacon_g_rapbinding', 'V4'))).toBe('ZBEACON_G_RAPBINDING_0001_G4BA');
        expect(inboundServiceIdOf(info('ZBEACON_F70_ODATA', 'V2'))).toBe('ZBEACON_F70_ODATA_IWSG');
        expect(inboundServiceIdOf({ ...info('ZSB', ''), bindingType: 'INA' })).toBeNull();
    });

    it('confirms the derived service by reading it', async () => {
        const { requestor } = recorder((call) => {
            if (call.path.includes('/businessservices/bindings/')) return xml(binding('ZBEACON_G_RAPBINDING', 'V4'));
            if (call.path === `${COM}/sco2/zbeacon_g_rapbinding_0001_g4ba`) return xml(sco2('ZBEACON_G_RAPBINDING_0001_G4BA', 'G4BA'));
            return xml('', 404);
        });

        const [resolved] = await resolveBindingInboundService(requestor, 'ZBEACON_G_RAPBINDING', null);

        expect(resolved?.problem).toBeNull();
        expect(resolved?.service).toEqual({ ibsId: 'ZBEACON_G_RAPBINDING_0001_G4BA', ibsType: 'G4BA', binding: 'ZBEACON_G_RAPBINDING' });
    });

    it('refuses a missing or unpublished binding with a reason, without failing', async () => {
        const missing = recorder(() => xml('', 404));
        const [gone] = await resolveBindingInboundService(missing.requestor, 'ZNOPE', null);
        expect(gone?.problem).toBe('binding-missing');

        const unpublished = recorder(() => xml(binding('ZB', 'V4', false)));
        const [draft] = await resolveBindingInboundService(unpublished.requestor, 'ZB', null);
        expect(draft?.problem).toBe('not-published');
        expect(draft?.message).toContain('not published');
    });

    it('falls back to the value help (by binding description) when the derived service is missing', async () => {
        const { requestor, calls } = recorder((call) => {
            if (call.path.includes('/businessservices/bindings/')) return xml(binding('ZBEACON_F01_ODATA', 'V2'));
            if (call.path.endsWith('/inboundService/valueHelp')) return xml(fixture('sco1-ibs-valuehelp-zbeacon.xml'));
            if (call.path === `${COM}/sco2/zbeacon_f01_odata_iwsg`) return calls.filter(c => c.path === call.path).length > 1 ? xml(sco2('ZBEACON_F01_ODATA_IWSG', 'IWSG')) : xml('', 404);
            return xml('', 404);
        });

        const [resolved] = await resolveBindingInboundService(requestor, 'ZBEACON_F01_ODATA', 'ZBEACON_COM');

        expect(resolved?.service?.ibsId).toBe('ZBEACON_F01_ODATA_IWSG');
        expect(calls.find(c => c.path.endsWith('/valueHelp'))?.params).toEqual({ name: 'ZBEACON_F01_ODATA*', data: 'ZBEACON_COM' });
    });
});

describe('publishCommScenario', () => {
    it('posts communicationScenarioID (not the template\'s name) stateless and accepts the sco1 status', async () => {
        const { requestor, calls } = recorder(() => xml(fixture('publish-sco1.xml')));

        const [status, error] = await publishCommScenario(requestor, 'zbeacon_com', NO_WAIT);

        expect(error).toBeNull();
        expect(status).toBe('p');
        expect(calls[0]?.path).toBe(`${COM}/sco1/$publish`);
        expect(calls[0]?.params).toEqual({ communicationScenarioID: 'ZBEACON_COM' });
        expect(calls[0]?.headers?.['X-sap-adt-sessiontype']).toBe('stateless');
    });

    it('reads a publishing status only in the namespace of its kind', () => {
        expect(publishingStatusText(fixture('publish-sco1.xml'), 'sco1')).toBe('p');
        expect(publishingStatusText(fixture('publish-sco1.xml'), 'sia6')).toBeNull();
    });
});

describe('ensureCommScenario', () => {
    // A scenario endpoint double: GET serves the document, POST creates, PUT replaces it
    function scenarioEndpoint(initial: string | null): (call: Call) => Reply {
        let document = initial;
        return (call) => {
            if (call.path.includes('/businessservices/bindings/')) return xml(binding('ZBEACON_G_RAPBINDING', 'V4'));
            if (call.path.startsWith(`${COM}/sco2/`)) return xml(sco2('ZBEACON_G_RAPBINDING_0001_G4BA', 'G4BA'));
            if (call.path.endsWith('/$publish')) return xml(fixture('publish-sco1.xml'));
            if (call.params?.['_action'] === 'LOCK') return xml(LOCK);
            if (call.params?.['_action'] === 'UNLOCK') return xml('');
            if (call.method === 'POST') {
                document = call.body ?? null;
                return xml(document ?? '', 201);
            }
            if (call.method === 'PUT') {
                document = (call.body ?? '').replace('</sco1:content>', '<sco1:publishStatus>u</sco1:publishStatus></sco1:content>');
                return xml(document);
            }
            return document ? xml(document) : xml('', 404);
        };
    }

    it('plans a create without writing anything (dry run)', async () => {
        const { requestor, calls } = recorder(scenarioEndpoint(null));

        const [result] = await ensureCommScenario(STATE, requestor, { scenarioName: 'ZTEST_COM', packageName: 'ZBEACON', create: true, oauth: true, addBindings: ['ZBEACON_G_RAPBINDING'], dryRun: true });

        expect(result?.steps).toEqual({ create: 'PLANNED', settings: 'SKIPPED', services: 'PLANNED', publish: 'PLANNED' });
        expect(result?.scenario?.inboundAuth.oauth2).toBe(true);
        expect(calls.filter(c => c.method !== 'GET')).toEqual([]);
    });

    it('refuses an existing scenario without a create, and checks every binding before writing', async () => {
        const missing = recorder(scenarioEndpoint(null));
        const [, notFound] = await ensureCommScenario(STATE, missing.requestor, { scenarioName: 'ZTEST_COM', addBindings: ['ZBEACON_G_RAPBINDING'] });
        expect(notFound?.message).toContain('does not exist');

        const bad = recorder((call) => (call.path.includes('/businessservices/bindings/') ? xml('', 404) : scenarioEndpoint(null)(call)));
        const [, badBinding] = await ensureCommScenario(STATE, bad.requestor, { scenarioName: 'ZTEST_COM', packageName: 'ZBEACON', create: true, addBindings: ['ZNOPE'] });
        expect(badBinding?.message).toContain('ZNOPE does not exist');
        expect(bad.calls.filter(c => c.method === 'POST')).toEqual([]);
    });

    it('skips a published scenario that already lists the binding: no save, no publish', async () => {
        const { requestor, calls } = recorder(scenarioEndpoint(fixture('sco1-zbeacon-com.xml')));

        const [result] = await ensureCommScenario(STATE, requestor, { scenarioName: 'ZBEACON_COM', oauth: true, addBindings: ['ZBEACON_G_RAPBINDING'] });

        expect(result?.servicesAlreadyListed).toEqual(['ZBEACON_G_RAPBINDING']);
        expect(result?.steps).toEqual({ create: 'SKIPPED', settings: 'SKIPPED', services: 'SKIPPED', publish: 'SKIPPED' });
        expect(calls.some(c => c.method === 'PUT' || c.path.endsWith('/$publish'))).toBe(false);
    });

    it('creates, saves the services and publishes a new scenario', async () => {
        const { requestor, calls } = recorder(scenarioEndpoint(null));

        const [result, error] = await ensureCommScenario(STATE, requestor, { scenarioName: 'ZTEST_COM', packageName: 'ZBEACON', create: true, oauth: true, addBindings: ['ZBEACON_G_RAPBINDING'], transport: 'K900001' });

        expect(error).toBeNull();
        expect(result?.steps).toEqual({ create: 'DONE', settings: 'SKIPPED', services: 'DONE', publish: 'DONE' });
        expect(calls.find(c => c.method === 'POST' && c.path === `${COM}/sco1`)?.params).toEqual({ corrNr: 'K900001' });
        expect(calls.find(c => c.method === 'PUT')?.params).toEqual({ lockHandle: 'H1', corrNr: 'K900001' });
    });
});
