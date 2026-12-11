/**
 * The transport a communication scenario is recorded on, from ADT's transport check
 *
 * The check names the package's recording (empty for a local package) and, under LOCKS, the request
 * that already holds the object. Verified on a local package (Madiba-Cloud-Dev: RECORDING empty, no
 * LOCKS); the LOCKS layout follows ADT's transport check data and is not yet seen on a recording package.
 */

import type { AsyncResult } from '../../../types/result';
import { ok, err } from '../../../types/result';
import type { AdtRequestor } from '../types';
import { escapeXml, safeParseXml } from '../../utils/xml';
import { checkResponse } from '../helpers';
import { scenarioPath } from './helpers';

const CHECK_PATH = '/sap/bc/adt/cts/transportchecks';
const CHECK_CONTENT_TYPE = 'application/vnd.sap.as+xml; charset=UTF-8; dataname=com.sap.adt.transport.service.checkData';

export interface CommScenarioTransport {
    /** The package records changes on transport requests */
    recordsChanges: boolean;
    /** Request that holds the scenario; null when none does (always null in a local package) */
    transport: string | null;
}

/**
 * Look up the transport of a communication scenario.
 *
 * @returns Recording and the holding request, or error
 */
export async function readCommScenarioTransport(client: AdtRequestor, name: string): AsyncResult<CommScenarioTransport, Error> {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<asx:abap version="1.0" xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA><PGMID/><OBJECT/><OBJECTNAME/><DEVCLASS/><SUPER_PACKAGE/><OPERATION>U</OPERATION><URI>${escapeXml(scenarioPath(name))}</URI></DATA></asx:values></asx:abap>`;
    const [response, requestErr] = await client.request({
        method: 'POST',
        path: CHECK_PATH,
        headers: { 'Accept': CHECK_CONTENT_TYPE, 'Content-Type': CHECK_CONTENT_TYPE },
        body,
    });
    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to check the transport of communication scenario ${name}`);
    if (checkErr) return err(checkErr);

    const [doc, parseErr] = safeParseXml(text);
    if (parseErr) return err(parseErr);
    const recording = doc.getElementsByTagName('RECORDING')[0]?.textContent?.trim() ?? '';
    const locks = doc.getElementsByTagName('LOCKS')[0];
    const holder = locks?.getElementsByTagName('TRKORR')[0]?.textContent?.trim() ?? '';
    return ok({ recordsChanges: recording !== '', transport: holder || null });
}
