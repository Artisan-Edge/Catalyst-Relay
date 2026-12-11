/**
 * IAM App (SIA6) — create, read, change (services, UI5 app ID, migration, authorizations and
 * restriction types) and publish an IAM app
 */

import { XMLSerializer } from '@xmldom/xmldom';
import type { AsyncResult, Result } from '../../../types/result';
import { ok, err } from '../../../types/result';
import type { AdtRequestor } from '../types';
import type { IamAppAuthorization, IamAppAuthItem, IamAuthFieldsLeftOpen, IamAppInfo, IamAppRestriction, IamAppService, IamPublishOptions, IamServiceRef } from './types';
import type { IamAuthObjectDetail, IamAuthorizationAddition } from './appAuthorizations';
import type { IamPublishError } from './publish';
import { escapeXml, safeParseXml } from '../../utils/xml';
import { checkResponse } from '../helpers';
import {
    ADTCORE_NS,
    BLUES_CONTENT_TYPE,
    IAM_BASE_PATH,
    PUBLISHING_CONTENT_TYPE,
    createIamDocument,
    iamDescription,
    iamName,
    iamObjectPath,
    lockIamObject,
    readIamDocument,
    unlockIamObject,
} from './helpers';
import { publishAndWait } from './publish';
import {
    appendIamAuthorizations,
    appendIamRestrictions,
    authItemMatches,
    checkIamAuthorization,
    hasIamAuthorization,
    hasIamRestriction,
    lostIamRestrictionFlags,
    parseAppAuthorizations,
    proposeIamAppRestrictions,
    readIamAuthObjectDetail,
    sameIamAuthorization,
    setIamRestrictionFlags,
    unlistedIamAuthFields,
    upgradedIamRestrictions,
} from './appAuthorizations';
import { isServiceListed, splitServiceName } from './serviceName';

const SIA6_NS = 'http://www.sap.com/iam/sia6';
const ATOM_NS = 'http://www.w3.org/2005/Atom';
const NAMEDITEM_NS = 'http://www.sap.com/adt/nameditem';
const SERVICE_VALUES_PATH = `${IAM_BASE_PATH}/sia6/service/values`;
const SERVICE_DETAIL_PATH = `${IAM_BASE_PATH}/sia6/service/detail`;
const SERVICE_DETAIL_ACCEPT = 'application/vnd.sap.adt.iam.servicedetail+xml';
const PUBLISH_PATH = `${IAM_BASE_PATH}/sia6/publish`;
const PUBLISHED_STATUS = 'p';
const DEFAULT_APP_TYPE = 'EXT';
const DEFAULT_IWSV_VERSION = '0001';
const INA1_SERVICE_TYPE = 'INA1';
// Customer namespace (Z*, Y*) except key-user apps (YY1_*), which the key-user tools own
const CUSTOMER_APP_NAME = /^(?!YY1_)[ZY]/;
/** migrationStatus of a migrated app; a catalog (created at 3) refuses apps without it */
export const MIGRATED_STATUS = '3';
// The service elements an IAM app stores per listed service, in document order.
const SERVICE_FIELDS = ['srvcType', 'srvcName', 'relServiceName', 'relServiceType', 'typeText', 'srvcDescription', 'uiadSource', 'transactionCodeSource'] as const;

/** Changes to save in one full-document PUT of an IAM app */
export interface IamAppChanges {
    /** Resolved service rows to append, keyed by SERVICE_FIELDS names */
    services?: Record<string, string>[];
    ui5AppId?: string;
    migrationStatus?: string;
    /** Authorizations to add (add-only); a second save then adds the restriction types SAP proposes */
    authorizations?: IamAppAuthorization[];
}

/** Document edits that need SAP lookups first (see applyIamAppChanges) */
export interface IamAppDocumentAdditions {
    /** The objects of changes.authorizations, as auth/detail returned them */
    authDetails?: IamAuthObjectDetail[];
    /** Restriction types to append */
    restrictions?: IamAppRestriction[];
    /** Restriction types already in the document whose flags to set as given */
    restrictionFlags?: IamAppRestriction[];
}

/** What a save applied, after re-checking the document read under the lock */
export interface IamAppSaveResult {
    /** Whether a PUT was sent (false: everything was already in place) */
    saved: boolean;
    /** Service rows appended */
    services: Record<string, string>[];
    /** ui5AppId before the save when the save changed it ('' when there was none); null when unchanged */
    previousUi5AppId: string | null;
    /** migrationStatus was set */
    migrated: boolean;
    /** Requested authorizations appended */
    authorizationsAdded: IamAppAuthorization[];
    /** Per authorization appended: object fields it named neither open nor fixed (written empty) */
    fieldsLeftOpen: IamAuthFieldsLeftOpen[];
    /** Authorization instances on the app that no requested authorization matches ([] when none were requested) */
    authorizationsNotRequested: IamAppAuthItem[];
    /** Proposed restriction types appended */
    restrictionsAdded: IamAppRestriction[];
    /** Restriction types on the app given the flags the proposal sets true (as written; flags are never turned off) */
    restrictionsUpdated: IamAppRestriction[];
    /** Restriction types on the app the proposal does not list ([] when no proposal was read) */
    restrictionsNotProposed: IamAppRestriction[];
}

// Restriction types a restriction save wrote
interface RestrictionWrites {
    added: IamAppRestriction[];
    updated: IamAppRestriction[];
}

// One locked save: what it applied, and the app as read under the lock (before the PUT)
interface SavePass {
    result: IamAppSaveResult;
    current: IamAppInfo;
}

/**
 * Create an empty IAM app.
 *
 * @param client - ADT client
 * @param name - IAM app name
 * @param packageName - Target package
 * @param description - App description (cut to 60 characters)
 * @param appType - Application type (default 'EXT')
 * @param transport - Transport request
 * @returns The app as created or error
 */
export async function createIamAppObject(
    client: AdtRequestor,
    name: string,
    packageName: string,
    description: string,
    appType = DEFAULT_APP_TYPE,
    transport?: string
): AsyncResult<IamAppInfo, Error> {
    const appName = iamName(name);
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<sia6:sia6 xmlns:sia6="${SIA6_NS}" xmlns:adtcore="${ADTCORE_NS}" adtcore:description="${escapeXml(iamDescription(description || appName))}" adtcore:language="EN" adtcore:name="${escapeXml(appName)}" adtcore:type="SIA6" adtcore:masterLanguage="EN">
  <adtcore:packageRef adtcore:name="${escapeXml(iamName(packageName))}"/>
  <sia6:content>
    <sia6:appID>${escapeXml(appName)}</sia6:appID>
    <sia6:appType>${escapeXml(iamName(appType))}</sia6:appType>
  </sia6:content>
</sia6:sia6>`;

    const [created, createErr] = await createIamDocument(client, 'sia6', appName, body, transport);
    if (createErr) return err(createErr);
    return parseIamApp(created, appName);
}

/**
 * Read an IAM app.
 *
 * @param client - ADT client
 * @param name - IAM app name
 * @returns The app, null when it does not exist, or error
 */
export async function readIamApp(
    client: AdtRequestor,
    name: string
): AsyncResult<IamAppInfo | null, Error> {
    const [xml, readErr] = await readIamDocument(client, 'sia6', iamName(name));
    if (readErr) return err(readErr);
    if (xml === null) return ok(null);
    return parseIamApp(xml, iamName(name));
}

/**
 * Parse an IAM app blues document.
 *
 * @param xml - Blues XML
 * @param name - IAM app name (for error messages)
 * @returns The app or error
 */
export function parseIamApp(xml: string, name: string): Result<IamAppInfo, Error> {
    const [doc, parseErr] = safeParseXml(xml);
    if (parseErr) return err(parseErr);

    const root = doc.documentElement;
    if (!root || root.namespaceURI !== SIA6_NS) return err(new Error(`IAM app ${name} response is not an IAM app document`));

    const services: IamAppService[] = [];
    const serviceElements = root.getElementsByTagNameNS(SIA6_NS, 'service');
    for (let i = 0; i < serviceElements.length; i++) {
        const element = serviceElements[i];
        if (!element) continue;
        const { name: serviceName, version } = splitServiceName(childText(element, 'relServiceName'));
        services.push({
            name: serviceName,
            version,
            type: childText(element, 'relServiceType'),
            typeText: childText(element, 'typeText'),
            description: childText(element, 'srvcDescription'),
            runtimeType: childText(element, 'srvcType'),
            runtimeName: childText(element, 'srvcName'),
        });
    }

    const packageRef = root.getElementsByTagNameNS(ADTCORE_NS, 'packageRef')[0];
    const { authorizations, restrictions } = parseAppAuthorizations(root);
    return ok({
        name: root.getAttributeNS(ADTCORE_NS, 'name') || name.toUpperCase(),
        description: root.getAttributeNS(ADTCORE_NS, 'description') ?? '',
        packageName: packageRef?.getAttributeNS(ADTCORE_NS, 'name') ?? '',
        appType: childText(root, 'appType'),
        ui5AppId: childText(root, 'ui5AppId'),
        services,
        authorizations,
        restrictions,
        publishStatus: childText(root, 'publishStatus'),
        migrationStatus: root.getElementsByTagNameNS(SIA6_NS, 'migrationStatus')[0] ? childText(root, 'migrationStatus') : null,
    });
}

/**
 * Set migrationStatus 3 on a customer EXT app whose migrationStatus element is empty (a guard for
 * older apps and other tenants; a catalog refuses unmigrated apps). Any other app is left alone.
 *
 * @param client - ADT client
 * @param name - IAM app name
 * @param transport - Transport request
 * @returns true when the app was migrated, false when it already was (or is not relay's to migrate), or error
 */
export async function ensureIamAppMigrated(
    client: AdtRequestor,
    name: string,
    transport?: string
): AsyncResult<boolean, Error> {
    const [app, readErr] = await readIamApp(client, name);
    if (readErr) return err(readErr);
    if (!app) return err(new Error(`IAM app ${iamName(name)} does not exist`));
    if (!needsMigration(app)) return ok(false);

    const [saved, saveErr] = await saveIamAppChanges(client, name, { migrationStatus: MIGRATED_STATUS }, transport);
    if (saveErr) return err(saveErr);
    return ok(saved.migrated);
}

/**
 * Whether relay may migrate the app: a customer-owned External App (see isCustomerExtApp) whose
 * migrationStatus element exists and is empty. SAP apps, inbound-service (IBS) apps and key-user
 * apps also show an empty element; they are never locked or written.
 */
export function needsMigration(app: IamAppInfo): boolean {
    return app.migrationStatus === '' && isCustomerExtApp(app);
}

/** A customer-owned External App: type EXT, name Z* or Y*, not a YY1_ key-user app */
export function isCustomerExtApp(app: IamAppInfo): boolean {
    return app.appType.toUpperCase() === DEFAULT_APP_TYPE && CUSTOMER_APP_NAME.test(app.name.toUpperCase());
}

/**
 * Resolve services to the rows an IAM app stores (resolve before taking a lock).
 *
 * G4BA and IWSV go through the service value help, then the service detail; INA1 (an InA
 * binding) goes to the service detail directly by binding name.
 *
 * @param client - ADT client
 * @param name - IAM app name
 * @param services - Services to resolve
 * @returns Rows keyed by SERVICE_FIELDS names, or error
 */
export async function resolveIamServices(
    client: AdtRequestor,
    name: string,
    services: IamServiceRef[]
): AsyncResult<Record<string, string>[], Error> {
    const appName = iamName(name);
    const details: Record<string, string>[] = [];
    for (const service of services) {
        const [detail, detailErr] = await resolveIamService(client, appName, service);
        if (detailErr) return err(detailErr);
        details.push(detail);
    }
    return ok(details);
}

/**
 * Save changes in one locked full-document PUT: read the app under the lock, drop what it already
 * has (services listed, equal ui5AppId, migration not pending, authorizations present), PUT the
 * rest back, unlock.
 *
 * With authorizations (add-only): each missing one's object is looked up (auth/detail) and an
 * instance appended. While a requested authorization is on the app, a second locked save appends
 * the restriction types SAP proposes from the saved authorizations that the app lacks, and turns on
 * the flags the proposal sets on types the app has (never off; no PUT when nothing differs). A final
 * read checks that SAP kept everything written (it drops unknown restriction types without a message).
 *
 * @param client - ADT client
 * @param name - IAM app name
 * @param changes - Resolved services to append, UI5 app ID, migration status, authorizations
 * @param transport - Transport request
 * @returns What was applied, or error
 */
export async function saveIamAppChanges(
    client: AdtRequestor,
    name: string,
    changes: IamAppChanges,
    transport?: string
): AsyncResult<IamAppSaveResult, Error> {
    const appName = iamName(name);
    const requested = changes.authorizations;
    if (requested === undefined) {
        const [pass, passErr] = await savePass(client, appName, changes, transport);
        if (passErr) return err(passErr);
        return ok(pass.result);
    }

    // Pass 1: services, ui5AppId, migration and missing authorizations (no lock when nothing is missing)
    const [first, firstErr] = await saveUnlessComplete(client, appName, changes, requested, transport);
    if (firstErr) return err(firstErr);
    const { current } = first;
    const result: IamAppSaveResult = {
        ...first.result,
        authorizationsNotRequested: current.authorizations.filter(item => !requested.some(wanted => authItemMatches(item, wanted))),
    };

    // Pass 2: the restriction types SAP proposes from the saved authorizations
    const onApp = result.authorizationsAdded.length > 0 || requested.some(wanted => hasIamAuthorization(current.authorizations, wanted));
    if (onApp) {
        const [proposed, proposalErr] = await proposeIamAppRestrictions(client, appName);
        if (proposalErr) return err(proposalErr);
        result.restrictionsNotProposed = current.restrictions.filter(restriction => !hasIamRestriction(proposed, restriction.id));

        const lacking = proposed.some(restriction => !hasIamRestriction(current.restrictions, restriction.id));
        if (lacking || upgradedIamRestrictions(current.restrictions, proposed).length > 0) {
            const [written, writeErr] = await withAppLock(client, appName, lockHandle => putRestrictions(client, appName, proposed, lockHandle, transport));
            if (writeErr) return err(writeErr);
            result.restrictionsAdded = written.added;
            result.restrictionsUpdated = written.updated;
            if (written.added.length > 0 || written.updated.length > 0) result.saved = true;
        }
    }

    // Verify: SAP answers 200 even when it drops what it does not know
    const writeCount = result.authorizationsAdded.length + result.restrictionsAdded.length + result.restrictionsUpdated.length;
    if (writeCount === 0) return ok(result);
    const [, verifyErr] = await verifySaved(client, appName, result);
    if (verifyErr) return err(verifyErr);
    return ok(result);
}

/**
 * Publish an IAM app locally and wait until SAP reports it published ('p').
 *
 * @param client - ADT client
 * @param name - IAM app name
 * @param options - Publish timing
 * @returns Publishing status code ('p') or IamPublishError
 */
export async function publishIamApp(
    client: AdtRequestor,
    name: string,
    options?: IamPublishOptions
): AsyncResult<string, IamPublishError> {
    const appName = iamName(name);
    return publishAndWait(client, {
        kind: 'sia6',
        name: appName,
        path: PUBLISH_PATH,
        params: { application: appName },
        accept: PUBLISHING_CONTENT_TYPE,
        contentType: PUBLISHING_CONTENT_TYPE,
        doneStatuses: [PUBLISHED_STATUS],
    }, options);
}

// Lock, save the changes the app lacks, unlock.
async function savePass(client: AdtRequestor, appName: string, changes: IamAppChanges, transport?: string): AsyncResult<SavePass, Error> {
    return withAppLock(client, appName, lockHandle => putChanges(client, appName, changes, lockHandle, transport));
}

// Pass 1 of a save with authorizations: no lock when only authorizations were asked for and the app has them all.
async function saveUnlessComplete(
    client: AdtRequestor,
    appName: string,
    changes: IamAppChanges,
    requested: readonly IamAppAuthorization[],
    transport?: string
): AsyncResult<SavePass, Error> {
    const hasOtherChanges = Object.keys(changes).some(key => key !== 'authorizations');
    if (hasOtherChanges) return savePass(client, appName, changes, transport);

    const [current, readErr] = await readIamApp(client, appName);
    if (readErr) return err(readErr);
    if (!current) return err(new Error(`IAM app ${appName} does not exist`));
    if (requested.some(wanted => !hasIamAuthorization(current.authorizations, wanted))) return savePass(client, appName, changes, transport);
    return ok({ result: emptySaveResult(), current });
}

// Lock the app, run the work, always unlock.
async function withAppLock<T>(client: AdtRequestor, appName: string, work: (lockHandle: string) => AsyncResult<T, Error>): AsyncResult<T, Error> {
    const [lockHandle, lockErr] = await lockIamObject(client, 'sia6', appName);
    if (lockErr) return err(lockErr);

    const [value, workErr] = await work(lockHandle);

    // Always release the lock, even if the save failed.
    const [, unlockErr] = await unlockIamObject(client, 'sia6', appName, lockHandle);
    if (workErr) return err(workErr);
    if (unlockErr) return err(unlockErr);
    return ok(value);
}

// GET the document under the lock, keep only what it lacks, PUT it back.
async function putChanges(
    client: AdtRequestor,
    appName: string,
    changes: IamAppChanges,
    lockHandle: string,
    transport?: string
): AsyncResult<SavePass, Error> {
    const [read, readErr] = await readAppDocument(client, appName);
    if (readErr) return err(readErr);
    const { xml, current } = read;

    const pending = pendingChanges(current, changes);
    const result: IamAppSaveResult = {
        ...emptySaveResult(),
        services: pending.services ?? [],
        previousUi5AppId: pending.ui5AppId !== undefined ? current.ui5AppId : null,
        migrated: pending.migrationStatus !== undefined,
        authorizationsAdded: pending.authorizations ?? [],
    };
    if (Object.keys(pending).length === 0) return ok({ result, current });

    const [authDetails, detailErr] = await readAuthObjects(client, appName, pending.authorizations ?? []);
    if (detailErr) return err(detailErr);

    const [body, buildErr] = applyIamAppChanges(xml, pending, { authDetails });
    if (buildErr) return err(buildErr);

    const [, putErr] = await putAppDocument(client, appName, body, lockHandle, transport);
    if (putErr) return err(putErr);
    return ok({ result: { ...result, saved: true, fieldsLeftOpen: fieldsLeftOpen(pending.authorizations ?? [], authDetails) }, current });
}

// Pass 2 under the lock: append the proposed restriction types the app still lacks, turn on the flags the proposal widens.
async function putRestrictions(
    client: AdtRequestor,
    appName: string,
    proposed: readonly IamAppRestriction[],
    lockHandle: string,
    transport?: string
): AsyncResult<RestrictionWrites, Error> {
    const [read, readErr] = await readAppDocument(client, appName);
    if (readErr) return err(readErr);

    const missing = proposed.filter(restriction => !hasIamRestriction(read.current.restrictions, restriction.id));
    const upgraded = upgradedIamRestrictions(read.current.restrictions, proposed);
    if (missing.length === 0 && upgraded.length === 0) return ok({ added: [], updated: [] });

    const [body, buildErr] = applyIamAppChanges(read.xml, {}, { restrictions: missing, restrictionFlags: upgraded });
    if (buildErr) return err(buildErr);

    const [, putErr] = await putAppDocument(client, appName, body, lockHandle, transport);
    if (putErr) return err(putErr);
    return ok({ added: missing, updated: upgraded });
}

// The app document as read, and parsed.
async function readAppDocument(client: AdtRequestor, appName: string): AsyncResult<{ xml: string; current: IamAppInfo }, Error> {
    const [xml, readErr] = await readIamDocument(client, 'sia6', appName);
    if (readErr) return err(readErr);
    if (xml === null) return err(new Error(`IAM app ${appName} does not exist`));
    const [current, parseErr] = parseIamApp(xml, appName);
    if (parseErr) return err(parseErr);
    return ok({ xml, current });
}

async function putAppDocument(client: AdtRequestor, appName: string, body: string, lockHandle: string, transport?: string): AsyncResult<void, Error> {
    const params: Record<string, string> = { lockHandle };
    if (transport) params['corrNr'] = transport;

    const [response, requestErr] = await client.request({
        method: 'PUT',
        path: iamObjectPath('sia6', appName),
        params,
        headers: { 'Content-Type': BLUES_CONTENT_TYPE, 'Accept': BLUES_CONTENT_TYPE },
        body,
    });

    const [, checkErr] = await checkResponse(response, requestErr, `Failed to save IAM app ${appName}`);
    if (checkErr) return err(checkErr);
    return ok(undefined);
}

// auth/detail once per object; each authorization is checked against its object's fields.
async function readAuthObjects(
    client: AdtRequestor,
    appName: string,
    authorizations: readonly IamAppAuthorization[]
): AsyncResult<IamAuthObjectDetail[], Error> {
    const details: IamAuthObjectDetail[] = [];
    for (const authorization of authorizations) {
        let detail = details.find(known => iamName(known.authObject) === iamName(authorization.authObject));
        if (!detail) {
            const [read, readErr] = await readIamAuthObjectDetail(client, appName, authorization.authObject);
            if (readErr) return err(readErr);
            details.push(read);
            detail = read;
        }
        const [, checkErr] = checkIamAuthorization(authorization, detail);
        if (checkErr) return err(checkErr);
    }
    return ok(details);
}

// Re-read the app and fail on anything appended, or any flag turned on, that SAP did not keep.
async function verifySaved(client: AdtRequestor, appName: string, saved: IamAppSaveResult): AsyncResult<void, Error> {
    const [app, readErr] = await readIamApp(client, appName);
    if (readErr) return err(readErr);
    if (!app) return err(new Error(`IAM app ${appName} does not exist after saving it`));

    const lost = [
        ...saved.authorizationsAdded.filter(wanted => !hasIamAuthorization(app.authorizations, wanted)).map(wanted => `authorization ${iamName(wanted.authObject)}`),
        ...saved.restrictionsAdded.filter(restriction => !hasIamRestriction(app.restrictions, restriction.id)).map(restriction => `restriction type ${restriction.id}`),
        ...saved.restrictionsUpdated.flatMap(restriction => lostRestrictionFlags(app.restrictions, restriction)),
    ];
    if (lost.length === 0) return ok(undefined);
    return err(new Error(`IAM app ${appName} was saved, but SAP did not keep ${lost.join(', ')}`));
}

// What of an upgraded restriction type the stored app lacks: the type itself, or the flags turned on.
function lostRestrictionFlags(stored: readonly IamAppRestriction[], written: IamAppRestriction): string[] {
    const kept = stored.find(restriction => iamName(restriction.id) === iamName(written.id));
    if (!kept) return [`restriction type ${written.id}`];
    const flags = lostIamRestrictionFlags(kept, written);
    if (flags.length === 0) return [];
    return [`${flags.join(', ')} on restriction type ${written.id}`];
}

// Per authorization written: the object's fields it did not name (an authorization naming them all is not listed)
function fieldsLeftOpen(authorizations: readonly IamAppAuthorization[], details: readonly IamAuthObjectDetail[]): IamAuthFieldsLeftOpen[] {
    const report: IamAuthFieldsLeftOpen[] = [];
    for (const authorization of authorizations) {
        const detail = details.find(known => iamName(known.authObject) === iamName(authorization.authObject));
        const fields = detail ? unlistedIamAuthFields(authorization, detail) : [];
        if (fields.length > 0) report.push({ authObject: iamName(authorization.authObject), fields });
    }
    return report;
}

function emptySaveResult(): IamAppSaveResult {
    return {
        saved: false,
        services: [],
        previousUi5AppId: null,
        migrated: false,
        authorizationsAdded: [],
        fieldsLeftOpen: [],
        authorizationsNotRequested: [],
        restrictionsAdded: [],
        restrictionsUpdated: [],
        restrictionsNotProposed: [],
    };
}

// The changes the current document still lacks (another session may have saved some since the caller read it)
function pendingChanges(current: IamAppInfo, changes: IamAppChanges): IamAppChanges {
    const pending: IamAppChanges = {};
    const services = (changes.services ?? []).filter(row => !isServiceListed(current.services, serviceRefOf(row)));
    if (services.length > 0) pending.services = services;
    if (changes.ui5AppId !== undefined && changes.ui5AppId.toUpperCase() !== current.ui5AppId.toUpperCase()) pending.ui5AppId = changes.ui5AppId;
    if (changes.migrationStatus !== undefined && current.migrationStatus === '') pending.migrationStatus = changes.migrationStatus;
    const authorizations = (changes.authorizations ?? [])
        .filter((wanted, index, all) => all.findIndex(other => sameIamAuthorization(other, wanted)) === index)
        .filter(wanted => !hasIamAuthorization(current.authorizations, wanted));
    if (authorizations.length > 0) pending.authorizations = authorizations;
    return pending;
}

/** The service reference a resolved row stands for (name, type, IWSV version) */
export function serviceRefOf(row: Record<string, string>): IamServiceRef {
    const { name, version } = splitServiceName(row['relServiceName'] ?? '');
    const ref: IamServiceRef = { name, type: (row['relServiceType'] ?? '') as IamServiceRef['type'] };
    if (version) ref.version = version;
    return ref;
}

/**
 * Apply changes to an IAM app document (atom links are dropped).
 *
 * @param xml - IAM app blues XML as read
 * @param changes - Service rows to append, UI5 app ID and migration status to set (migrationStatus only
 *   where the element exists; SAP owns whether it is there), authorizations to append
 * @param additions - Each authorization's object detail (required with changes.authorizations),
 *   restriction types to append, and restriction types in the document whose flags to set
 * @returns The document to PUT, or error
 */
export function applyIamAppChanges(xml: string, changes: IamAppChanges, additions: IamAppDocumentAdditions = {}): Result<string, Error> {
    const [doc, parseErr] = safeParseXml(xml);
    if (parseErr) return err(parseErr);
    const root = doc.documentElement;
    if (!root || root.namespaceURI !== SIA6_NS) return err(new Error('Not an IAM app document'));

    const links = root.getElementsByTagNameNS(ATOM_NS, 'link');
    for (let i = links.length - 1; i >= 0; i--) {
        const link = links[i];
        link?.parentNode?.removeChild(link);
    }

    const content = root.getElementsByTagNameNS(SIA6_NS, 'content')[0];
    if (!content) return err(new Error('IAM app document has no sia6:content element'));

    if (changes.services && changes.services.length > 0) {
        const container = root.getElementsByTagNameNS(SIA6_NS, 'services')[0];
        if (!container) return err(new Error('IAM app document has no sia6:services element'));
        for (const detail of changes.services) {
            const service = doc.createElementNS(SIA6_NS, 'sia6:service');
            for (const field of SERVICE_FIELDS) {
                const element = doc.createElementNS(SIA6_NS, `sia6:${field}`);
                const value = detail[field] ?? '';
                if (value) element.appendChild(doc.createTextNode(value));
                service.appendChild(element);
            }
            container.appendChild(service);
        }
    }

    if (changes.ui5AppId !== undefined) setChildText(doc, content, 'ui5AppId', changes.ui5AppId, 'appType');
    if (changes.migrationStatus !== undefined) setChildText(doc, content, 'migrationStatus', changes.migrationStatus, null);

    const additionsWithDetail: IamAuthorizationAddition[] = [];
    for (const authorization of changes.authorizations ?? []) {
        const detail = additions.authDetails?.find(known => iamName(known.authObject) === iamName(authorization.authObject));
        if (!detail) return err(new Error(`No detail of authorization object ${iamName(authorization.authObject)} to build it from`));
        additionsWithDetail.push({ authorization, detail });
    }
    if (additionsWithDetail.length > 0) {
        const [, authErr] = appendIamAuthorizations(doc, root, additionsWithDetail);
        if (authErr) return err(authErr);
    }
    if (additions.restrictionFlags && additions.restrictionFlags.length > 0) {
        const [, flagsErr] = setIamRestrictionFlags(doc, root, additions.restrictionFlags);
        if (flagsErr) return err(flagsErr);
    }
    if (additions.restrictions && additions.restrictions.length > 0) {
        const [, restrictionErr] = appendIamRestrictions(doc, root, additions.restrictions);
        if (restrictionErr) return err(restrictionErr);
    }

    return ok(new XMLSerializer().serializeToString(doc));
}

// Set <sia6:localName> under content; a missing element goes after `after`, or is left out when `after` is null.
function setChildText(doc: Document, content: Element, localName: string, value: string, after: string | null): void {
    let element = content.getElementsByTagNameNS(SIA6_NS, localName)[0];
    if (!element) {
        if (after === null) return;
        element = doc.createElementNS(SIA6_NS, `sia6:${localName}`);
        const anchor = content.getElementsByTagNameNS(SIA6_NS, after)[0];
        content.insertBefore(element, anchor?.nextSibling ?? null);
    }
    while (element.firstChild) element.removeChild(element.firstChild);
    if (value) element.appendChild(doc.createTextNode(value));
}

// G4BA / IWSV: value help → the service's key as SAP lists it; INA1: the binding name. Then the service detail.
async function resolveIamService(
    client: AdtRequestor,
    appName: string,
    service: IamServiceRef
): AsyncResult<Record<string, string>, Error> {
    const [key, keyErr] = service.type === INA1_SERVICE_TYPE ? [iamName(service.name), null] as const : await findServiceKey(client, service);
    if (keyErr) return err(keyErr);

    const [response, requestErr] = await client.request({
        method: 'GET',
        path: SERVICE_DETAIL_PATH,
        params: { serviceName: key, serviceType: service.type, appName },
        headers: { 'Accept': SERVICE_DETAIL_ACCEPT },
    });

    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to resolve ${service.type} service ${service.name}`);
    if (checkErr) return err(checkErr);

    const [doc, parseErr] = safeParseXml(text);
    if (parseErr) return err(parseErr);
    const root = doc.documentElement;
    if (!root) return err(new Error(`Empty service detail for ${service.name}`));

    const detail: Record<string, string> = {};
    for (const field of SERVICE_FIELDS) detail[field] = childText(root, field);
    if (detail['srvcName']) return ok(detail);
    if (service.type === INA1_SERVICE_TYPE) return err(new Error(`InA service binding ${key} has no INA1 service; check the name and that the binding is active`));
    return err(new Error(`Service detail for ${service.type} service ${service.name} carries no runtime service name`));
}

// G4BA items are the binding name; IWSV items are "<SERVICE><padding><VERSION>".
async function findServiceKey(client: AdtRequestor, service: IamServiceRef): AsyncResult<string, Error> {
    const name = iamName(service.name);
    const version = service.version ?? DEFAULT_IWSV_VERSION;

    const [response, requestErr] = await client.request({
        method: 'GET',
        path: SERVICE_VALUES_PATH,
        params: { name: `${name}*`, data: service.type },
        headers: { 'Accept': 'application/vnd.sap.adt.nameditems.v1+xml' },
    });

    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to look up ${service.type} service ${service.name}`);
    if (checkErr) return err(checkErr);

    const [doc, parseErr] = safeParseXml(text);
    if (parseErr) return err(parseErr);

    const items = doc.getElementsByTagNameNS(NAMEDITEM_NS, 'name');
    for (let i = 0; i < items.length; i++) {
        const key = items[i]?.textContent ?? '';
        const [itemName, itemVersion] = key.trim().split(/\s+/);
        if (itemName !== name) continue;
        if (service.type === 'IWSV' && itemVersion !== version) continue;
        return ok(key);
    }

    const what = service.type === 'IWSV' ? `OData V2 service ${name} version ${version}` : `OData V4 service binding ${name}`;
    return err(new Error(`${what} is not offered by the IAM service value help; check the name and that the binding is published`));
}

// Text of the first descendant <sia6:localName>, or '' when absent.
function childText(parent: Element, localName: string): string {
    return parent.getElementsByTagNameNS(SIA6_NS, localName)[0]?.textContent?.trim() ?? '';
}
