/**
 * Communication scenario helpers — paths, read, create, lock and save of SCO1 "blues" documents
 *
 * Internal to the com files. Like IAM objects, a scenario has no source and no inactive version:
 * a create or PUT is live at once; "Publish Locally" makes it usable in communication arrangements.
 */

import type { AsyncResult } from '../../../types/result';
import { ok, err } from '../../../types/result';
import type { AdtRequestor } from '../types';
import { extractLockHandle } from '../../utils/xml';
import { checkResponse } from '../helpers';

export const COM_BASE_PATH = '/sap/bc/adt/aps/cloud/com';
export const SCO1_PATH = `${COM_BASE_PATH}/sco1`;
export const SCO2_PATH = `${COM_BASE_PATH}/sco2`;
export const SCO1_NS = 'http://www.sap.com/com/sco1';
export const SCO2_NS = 'http://www.sap.com/com/sco2';
export const ADTCORE_NS = 'http://www.sap.com/adt/core';
export const ATOM_NS = 'http://www.w3.org/2005/Atom';
export const BLUES_CONTENT_TYPE = 'application/vnd.sap.adt.blues.v1+xml';
// adtcore:description limit, as for IAM objects
const DESCRIPTION_MAX_LENGTH = 60;
const NOT_FOUND_STATUS = 404;
const LOCK_ACCEPT_HEADER = 'application/*,application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result';
// SAP's answer to a create or save without corrNr in a package that records changes
const MISSING_CORRNR = /Parameter corrNr could not be found/i;
// A scenario in a package with the Standard ABAP language version ($TMP): created, then never editable on cloud
const LANGUAGE_VERSION_REFUSAL = /S_ABPLNGVS/;

/** A scenario or inbound service name as SAP stores it: trimmed, upper case. */
export function comName(name: string): string {
    return name.trim().toUpperCase();
}

/** A description cut to SAP's limit. */
export function comDescription(text: string): string {
    return text.slice(0, DESCRIPTION_MAX_LENGTH);
}

/** ADT resource path of a scenario. */
export function scenarioPath(name: string): string {
    return `${SCO1_PATH}/${encodeURIComponent(name.trim().toLowerCase())}`;
}

/**
 * Read a document (scenario or inbound service).
 *
 * @returns The XML, null when the object does not exist, or error
 */
export async function readComDocument(client: AdtRequestor, path: string, label: string): AsyncResult<string | null, Error> {
    const [response, requestErr] = await client.request({ method: 'GET', path, headers: { 'Accept': BLUES_CONTENT_TYPE } });
    if (!requestErr && response?.status === NOT_FOUND_STATUS) return ok(null);
    return checkResponse(response, requestErr, `Failed to read ${label}`);
}

/**
 * Create a scenario from its full document.
 *
 * @returns The created document or error
 */
export async function createScenarioDocument(client: AdtRequestor, name: string, body: string, transport?: string): AsyncResult<string, Error> {
    const params: Record<string, string> = {};
    if (transport) params['corrNr'] = transport;
    const [response, requestErr] = await client.request({
        method: 'POST',
        path: SCO1_PATH,
        params,
        headers: { 'Content-Type': BLUES_CONTENT_TYPE, 'Accept': BLUES_CONTENT_TYPE },
        body,
    });
    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to create communication scenario ${name}`);
    if (checkErr) return err(explainWriteError(checkErr));
    return ok(text);
}

/**
 * Lock a scenario, run the action with the handle, and unlock whatever the action returned.
 *
 * @returns The action's result or error (an unlock failure after a successful action is reported)
 */
export async function withScenarioLock<T>(client: AdtRequestor, name: string, action: (lockHandle: string) => AsyncResult<T, Error>): AsyncResult<T, Error> {
    const path = scenarioPath(name);
    const [response, requestErr] = await client.request({
        method: 'POST',
        path,
        params: { '_action': 'LOCK', 'accessMode': 'MODIFY' },
        headers: { 'Accept': LOCK_ACCEPT_HEADER },
    });
    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to lock communication scenario ${name}`);
    if (checkErr) return err(explainWriteError(checkErr));
    const [lockHandle, extractErr] = extractLockHandle(text);
    if (extractErr) return err(new Error(`Failed to extract lock handle: ${extractErr.message}`));

    const [result, actionErr] = await action(lockHandle);
    const [unlockResponse, unlockRequestErr] = await client.request({
        method: 'POST',
        path,
        params: { '_action': 'UNLOCK', 'lockHandle': lockHandle },
    });
    const [, unlockErr] = await checkResponse(unlockResponse, unlockRequestErr, `Failed to unlock communication scenario ${name}`);
    if (actionErr) return err(actionErr);
    if (unlockErr) return err(unlockErr);
    return ok(result);
}

/**
 * Save a scenario's full document (under a lock from withScenarioLock).
 *
 * @returns The saved document as SAP returns it, or error
 */
export async function putScenarioDocument(client: AdtRequestor, name: string, body: string, lockHandle: string, transport?: string): AsyncResult<string, Error> {
    const params: Record<string, string> = { lockHandle };
    if (transport) params['corrNr'] = transport;
    const [response, requestErr] = await client.request({
        method: 'PUT',
        path: scenarioPath(name),
        params,
        headers: { 'Content-Type': BLUES_CONTENT_TYPE, 'Accept': BLUES_CONTENT_TYPE },
        body,
    });
    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to save communication scenario ${name}`);
    if (checkErr) return err(explainWriteError(checkErr));
    return ok(text);
}

// SAP's wording names neither the transport nor the language version: say what to do instead
function explainWriteError(error: Error): Error {
    if (MISSING_CORRNR.test(error.message)) return new Error(`${error.message}: the package records changes, so a transport request is required`, { cause: error });
    if (LANGUAGE_VERSION_REFUSAL.test(error.message)) return new Error(`${error.message}. The scenario's package does not use ABAP for Cloud Development (e.g. $TMP); create scenarios in a cloud development package`, { cause: error });
    return error;
}
