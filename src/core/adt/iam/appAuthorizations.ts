/**
 * IAM App (SIA6) authorizations and restriction types — read, match, look up, append and upgrade
 *
 * Both live in the app document under http://www.sap.com/aps/common/authorization. Relay only
 * adds: an authorization instance (authItem) with its object's fields, the restriction types SAP
 * proposes from the app's saved authorizations, and on a restriction type already on the app the
 * access flags the proposal turns on (never off). SAP fills texts, val, isActvt and the instance
 * UUID on save.
 */

import type { AsyncResult, Result } from '../../../types/result';
import { ok, err } from '../../../types/result';
import type { AdtRequestor } from '../types';
import type { IamAppAuthItem, IamAppAuthorization, IamAppRestriction, IamAuthFieldRange, IamAuthFieldValues } from './types';
import { safeParseXml } from '../../utils/xml';
import { childElements } from '../../utils/xmlDom';
import { checkResponse } from '../helpers';
import { IAM_BASE_PATH, iamName, requireRoot } from './helpers';

export const AUTH_NS = 'http://www.sap.com/aps/common/authorization';
const AUTH_PREFIX = 'commonAuthorization';
const AUTH_DETAIL_PATH = `${IAM_BASE_PATH}/sia6/auth/detail`;
const AUTH_DETAIL_ACCEPT = 'application/vnd.sap.adt.aps.common.authdetail+xml';
const PROPOSAL_PATH = `${IAM_BASE_PATH}/sia6/restrictionType/proposal`;
const PROPOSAL_ACCEPT = 'application/vnd.sap.adt.sia6.restrictiontypeproposal+xml';
// Status ADT writes on authorizations it saves (SAP stores '' when none is sent)
const AUTH_STATUS = 'U';
const FIRST_INSTANCE_ID = '0001';
const INSTANCE_ID_LENGTH = 4;
// Access flags of a restriction type, in document order
const RESTRICTION_FLAGS = ['writeAccess', 'readAccess', 'f4Access'] as const;
export type IamRestrictionFlag = typeof RESTRICTION_FLAGS[number];

/** An authorization object as auth/detail returns it for an app */
export interface IamAuthObjectDetail {
    authObject: string;
    /** Instance ID SAP proposes for a new instance on the app, e.g. '0001' */
    instanceId: string;
    /** Field names in the object's order */
    fields: string[];
}

/** An authorization to append, with its object's detail */
export interface IamAuthorizationAddition {
    authorization: IamAppAuthorization;
    detail: IamAuthObjectDetail;
}

/**
 * Read the authorizations and restriction types of an IAM app document.
 *
 * @param root - sia6 root element
 * @returns Authorization instances and restriction types, in document order
 */
export function parseAppAuthorizations(root: Element): { authorizations: IamAppAuthItem[]; restrictions: IamAppRestriction[] } {
    const authorizations: IamAppAuthItem[] = [];
    const auths = root.getElementsByTagNameNS(AUTH_NS, 'auths')[0];
    for (const auth of children(auths, 'auth')) {
        const authObject = childValue(auth, 'authObject');
        for (const item of children(firstChild(auth, 'authItems'), 'authItem')) {
            authorizations.push({
                authObject: childValue(item, 'authObject') || authObject,
                instanceId: childValue(item, 'authObjectInstID'),
                fields: children(firstChild(item, 'values'), 'value').map(parseFieldValues),
            });
        }
    }
    return { authorizations, restrictions: parseRestrictions(root.getElementsByTagNameNS(AUTH_NS, 'restrictions')[0]) };
}

/**
 * Whether an authorization instance stands for a requested authorization: same object, each fixed
 * field holds exactly its value (one range, no high value), and every open field is present.
 */
export function authItemMatches(item: IamAppAuthItem, wanted: IamAppAuthorization): boolean {
    if (iamName(item.authObject) !== iamName(wanted.authObject)) return false;
    const fieldOf = (name: string): IamAuthFieldValues | undefined => item.fields.find(field => iamName(field.field) === iamName(name));

    for (const fixed of wanted.fixedValues) {
        const ranges = fieldOf(fixed.field)?.ranges ?? [];
        if (ranges.length !== 1) return false;
        if (ranges[0]?.low !== fixed.value.trim() || ranges[0]?.high !== '') return false;
    }
    return wanted.openFields.every(name => fieldOf(name) !== undefined);
}

/** Whether an app already has a requested authorization (see authItemMatches) */
export function hasIamAuthorization(items: readonly IamAppAuthItem[], wanted: IamAppAuthorization): boolean {
    return items.some(item => authItemMatches(item, wanted));
}

/** Whether two requested authorizations ask for the same thing (field order and case aside) */
export function sameIamAuthorization(a: IamAppAuthorization, b: IamAppAuthorization): boolean {
    return authorizationKey(a) === authorizationKey(b);
}

/** Whether a restriction type ID is among the restrictions */
export function hasIamRestriction(restrictions: readonly IamAppRestriction[], id: string): boolean {
    return restrictions.some(restriction => iamName(restriction.id) === iamName(id));
}

/**
 * Restriction types on the app whose flags a proposal widens: each with every flag the proposal
 * sets true turned on, the rest as on the app (a flag is never turned off; text kept).
 *
 * @param current - Restriction types on the app
 * @param proposed - Restriction types SAP proposes
 * @returns The upgraded restriction types, in the app's order ([] when none)
 */
export function upgradedIamRestrictions(current: readonly IamAppRestriction[], proposed: readonly IamAppRestriction[]): IamAppRestriction[] {
    const upgraded: IamAppRestriction[] = [];
    for (const restriction of current) {
        const proposal = proposed.find(candidate => iamName(candidate.id) === iamName(restriction.id));
        if (!proposal) continue;
        if (!RESTRICTION_FLAGS.some(flag => proposal[flag] && !restriction[flag])) continue;
        upgraded.push({
            ...restriction,
            writeAccess: restriction.writeAccess || proposal.writeAccess,
            readAccess: restriction.readAccess || proposal.readAccess,
            f4Access: restriction.f4Access || proposal.f4Access,
        });
    }
    return upgraded;
}

/** Flags set on the written restriction type that the stored one lacks ([] when it kept them all) */
export function lostIamRestrictionFlags(stored: IamAppRestriction, written: IamAppRestriction): IamRestrictionFlag[] {
    return RESTRICTION_FLAGS.filter(flag => written[flag] && !stored[flag]);
}

/**
 * Check a requested authorization against its object: every field it names is a field of the
 * object, and no field is named twice.
 *
 * @param wanted - Requested authorization
 * @param detail - The object as auth/detail returned it
 * @returns void or error
 */
export function checkIamAuthorization(wanted: IamAppAuthorization, detail: IamAuthObjectDetail): Result<void, Error> {
    const object = iamName(wanted.authObject);
    const named = [...wanted.openFields, ...wanted.fixedValues.map(fixed => fixed.field)].map(iamName);
    const known = new Set(detail.fields.map(iamName));

    const unknown = named.filter(field => !known.has(field));
    if (unknown.length > 0) {
        return err(new Error(`Authorization object ${object} has no field ${unknown.join(', ')} (its fields: ${detail.fields.join(', ')})`));
    }
    const repeated = named.filter((field, index) => named.indexOf(field) !== index);
    if (repeated.length > 0) {
        return err(new Error(`Authorization ${object} names field ${[...new Set(repeated)].join(', ')} more than once (open and fixed fields must differ)`));
    }
    return ok(undefined);
}

/** Fields of the object the authorization names neither open nor fixed (they are written empty) */
export function unlistedIamAuthFields(wanted: IamAppAuthorization, detail: IamAuthObjectDetail): string[] {
    const named = new Set([...wanted.openFields, ...wanted.fixedValues.map(fixed => fixed.field)].map(iamName));
    return detail.fields.map(iamName).filter(field => !named.has(field));
}

/**
 * Read an authorization object's fields and the instance ID SAP proposes for it on an app.
 *
 * @param client - ADT client
 * @param appName - IAM app name
 * @param authObject - Authorization object
 * @returns The object's detail or error
 */
export async function readIamAuthObjectDetail(
    client: AdtRequestor,
    appName: string,
    authObject: string
): AsyncResult<IamAuthObjectDetail, Error> {
    const object = iamName(authObject);
    const [response, requestErr] = await client.request({
        method: 'GET',
        path: AUTH_DETAIL_PATH,
        params: { authObject: object, wbObjectName: iamName(appName) },
        headers: { 'Accept': AUTH_DETAIL_ACCEPT },
    });

    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to read authorization object ${object}`);
    if (checkErr) return err(checkErr);

    const [doc, parseErr] = safeParseXml(text);
    if (parseErr) return err(parseErr);
    const [, rootErr] = requireRoot(doc, AUTH_NS, 'authDetail', `Authorization object ${object}`);
    if (rootErr) return err(rootErr);

    const root = doc.documentElement;
    const fields = children(firstChild(root, 'fields'), 'field').map(field => childValue(field, 'value')).filter(Boolean);
    if (fields.length === 0) return err(new Error(`Authorization object ${object} has no fields; check that it exists`));
    return ok({ authObject: childValue(root, 'object') || object, instanceId: childValue(root, 'instanceId'), fields });
}

/**
 * The restriction types SAP proposes for an app, from its saved authorizations.
 *
 * @param client - ADT client
 * @param appName - IAM app name
 * @returns Proposed restriction types ([] when none) or error
 */
export async function proposeIamAppRestrictions(
    client: AdtRequestor,
    appName: string
): AsyncResult<IamAppRestriction[], Error> {
    const name = iamName(appName);
    const [response, requestErr] = await client.request({
        method: 'GET',
        path: PROPOSAL_PATH,
        params: { appName: name },
        headers: { 'Accept': PROPOSAL_ACCEPT },
    });

    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to read the restriction type proposal of IAM app ${name}`);
    if (checkErr) return err(checkErr);

    const [doc, parseErr] = safeParseXml(text);
    if (parseErr) return err(parseErr);
    const [, rootErr] = requireRoot(doc, AUTH_NS, 'restrictions', `Restriction type proposal of IAM app ${name}`);
    if (rootErr) return err(rootErr);
    return ok(parseRestrictions(doc.documentElement ?? undefined));
}

/**
 * Append authorization instances to an app document. An object already on the app gets another
 * authItem (instance ID past the ones it has); existing items are not touched.
 *
 * @param doc - App document being edited
 * @param root - Its sia6 root
 * @param additions - Authorizations with their objects' detail
 * @returns void or error
 */
export function appendIamAuthorizations(doc: Document, root: Element, additions: readonly IamAuthorizationAddition[]): Result<void, Error> {
    const container = root.getElementsByTagNameNS(AUTH_NS, 'auths')[0];
    if (!container) return err(new Error(`IAM app document has no ${AUTH_PREFIX}:auths element`));

    for (const { authorization, detail } of additions) {
        const [, checkErr] = checkIamAuthorization(authorization, detail);
        if (checkErr) return err(checkErr);

        const object = iamName(authorization.authObject);
        let auth = children(container, 'auth').find(element => iamName(childValue(element, 'authObject')) === object);
        if (!auth) {
            auth = element(doc, 'auth', [element(doc, 'authObject', object), element(doc, 'status', AUTH_STATUS), element(doc, 'authItems')]);
            container.appendChild(auth);
        }
        let items = firstChild(auth, 'authItems');
        if (!items) {
            items = element(doc, 'authItems');
            auth.appendChild(items);
        }

        const usedIds = children(items, 'authItem').map(item => childValue(item, 'authObjectInstID'));
        items.appendChild(authItemElement(doc, authorization, detail, nextInstanceId(detail.instanceId, usedIds)));
    }
    return ok(undefined);
}

/**
 * Append restriction types to an app document, as given (text only when there is one).
 *
 * @param doc - App document being edited
 * @param root - Its sia6 root
 * @param restrictions - Restriction types to append
 * @returns void or error
 */
export function appendIamRestrictions(doc: Document, root: Element, restrictions: readonly IamAppRestriction[]): Result<void, Error> {
    const container = root.getElementsByTagNameNS(AUTH_NS, 'restrictions')[0];
    if (!container) return err(new Error(`IAM app document has no ${AUTH_PREFIX}:restrictions element`));

    for (const restriction of restrictions) {
        const fields = [element(doc, 'id', restriction.id)];
        if (restriction.text) fields.push(element(doc, 'text', restriction.text));
        fields.push(...RESTRICTION_FLAGS.map(flag => element(doc, flag, String(restriction[flag]))));
        container.appendChild(element(doc, 'restriction', fields));
    }
    return ok(undefined);
}

/**
 * Set the access flags of restriction types already in an app document (matched by ID; id and
 * text are left as they are). A missing flag element is appended.
 *
 * @param doc - App document being edited
 * @param root - Its sia6 root
 * @param restrictions - Restriction types with the flags to write
 * @returns void or error
 */
export function setIamRestrictionFlags(doc: Document, root: Element, restrictions: readonly IamAppRestriction[]): Result<void, Error> {
    const container = root.getElementsByTagNameNS(AUTH_NS, 'restrictions')[0];
    if (!container) return err(new Error(`IAM app document has no ${AUTH_PREFIX}:restrictions element`));

    for (const restriction of restrictions) {
        const target = children(container, 'restriction').find(candidate => iamName(childValue(candidate, 'id')) === iamName(restriction.id));
        if (!target) return err(new Error(`IAM app document has no restriction type ${restriction.id} to update`));
        for (const flag of RESTRICTION_FLAGS) {
            const existing = firstChild(target, flag);
            if (!existing) {
                target.appendChild(element(doc, flag, String(restriction[flag])));
                continue;
            }
            while (existing.firstChild) existing.removeChild(existing.firstChild);
            existing.appendChild(doc.createTextNode(String(restriction[flag])));
        }
    }
    return ok(undefined);
}

// authItem with one value per field of the object: fixed fields carry their value, every other field is left empty.
function authItemElement(doc: Document, authorization: IamAppAuthorization, detail: IamAuthObjectDetail, instanceId: string): Element {
    const object = iamName(authorization.authObject);
    const fixed = new Map(authorization.fixedValues.map(entry => [iamName(entry.field), entry.value.trim()]));
    const values = detail.fields.map(field => element(doc, 'value', [
        element(doc, 'field', iamName(field)),
        element(doc, 'status', AUTH_STATUS),
        element(doc, 'fieldValues', [element(doc, 'fieldValue', [
            element(doc, 'lowValue', fixed.get(iamName(field)) ?? ''),
            element(doc, 'highValue'),
        ])]),
    ]));
    return element(doc, 'authItem', [
        element(doc, 'authObjectInstID', instanceId),
        element(doc, 'authObject', object),
        element(doc, 'status', AUTH_STATUS),
        element(doc, 'values', values),
    ]);
}

// SAP's proposed ID unless an item of the object already uses it; then one past the highest.
function nextInstanceId(proposed: string, usedIds: readonly string[]): string {
    const id = proposed || FIRST_INSTANCE_ID;
    if (!usedIds.includes(id)) return id;
    const highest = Math.max(0, ...usedIds.map(used => Number.parseInt(used, 10)).filter(Number.isFinite));
    return String(highest + 1).padStart(INSTANCE_ID_LENGTH, '0');
}

function authorizationKey(authorization: IamAppAuthorization): string {
    const open = authorization.openFields.map(iamName).sort();
    const fixed = authorization.fixedValues.map(entry => `${iamName(entry.field)}=${entry.value.trim()}`).sort();
    return JSON.stringify([iamName(authorization.authObject), open, fixed]);
}

function parseFieldValues(value: Element): IamAuthFieldValues {
    const ranges: IamAuthFieldRange[] = children(firstChild(value, 'fieldValues'), 'fieldValue')
        .map(range => ({ low: childValue(range, 'lowValue'), high: childValue(range, 'highValue') }))
        .filter(range => range.low !== '' || range.high !== '');
    return { field: childValue(value, 'field'), ranges };
}

function parseRestrictions(container: Element | undefined): IamAppRestriction[] {
    return children(container, 'restriction').map(restriction => ({
        id: childValue(restriction, 'id'),
        text: childValue(restriction, 'text'),
        writeAccess: childValue(restriction, 'writeAccess') === 'true',
        readAccess: childValue(restriction, 'readAccess') === 'true',
        f4Access: childValue(restriction, 'f4Access') === 'true',
    }));
}

// <commonAuthorization:localName> with text, or with child elements.
function element(doc: Document, localName: string, content: string | Element[] = ''): Element {
    const created = doc.createElementNS(AUTH_NS, `${AUTH_PREFIX}:${localName}`);
    if (typeof content === 'string') {
        if (content) created.appendChild(doc.createTextNode(content));
        return created;
    }
    for (const child of content) created.appendChild(child);
    return created;
}

// Direct child elements <commonAuthorization:localName> (the same names recur at several levels).
function children(parent: Element | null | undefined, localName: string): Element[] {
    return childElements(parent ?? null, localName, AUTH_NS);
}

function firstChild(parent: Element | null | undefined, localName: string): Element | undefined {
    return children(parent, localName)[0];
}

function childValue(parent: Element, localName: string): string {
    return firstChild(parent, localName)?.textContent?.trim() ?? '';
}
