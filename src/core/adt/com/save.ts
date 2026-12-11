/**
 * Communication scenario save — settings and inbound services in one locked full-document PUT
 *
 * The document is read again under the lock and only what it lacks is applied, so a re-run (or
 * another session's save in between) does not duplicate rows. A new row needs only its position,
 * ID, type and text: SAP fills in the service's runtime name and type text on save.
 */

import { XMLSerializer } from '@xmldom/xmldom';
import type { AsyncResult, Result } from '../../../types/result';
import { ok, err } from '../../../types/result';
import type { AdtRequestor } from '../types';
import type { CommInboundService, CommInboundServiceCandidate } from './types';
import { safeParseXml } from '../../utils/xml';
import { ATOM_NS, SCO1_NS, comName, putScenarioDocument, withScenarioLock } from './helpers';
import { parseCommScenario, readCommScenarioDocument } from './scenario';

const INBOUND_ID_WIDTH = 4;
// Elements of a new row, in the order SAP serializes them; SAP fills in the rest
const ROW_FIELDS = ['inboundID', 'ibsID', 'ibsType', 'text'] as const;

export interface CommScenarioChanges {
    /** Turn on OAuth 2.0 for inbound communication */
    oauth?: boolean;
    /** Turn scopeDependent off when it is on */
    scopeIndependent?: boolean;
    addServices?: CommInboundServiceCandidate[];
    /** Inbound service IDs to take off */
    removeServices?: string[];
}

export interface CommScenarioSaveResult {
    /** Whether a PUT was sent (false: everything was already in place) */
    saved: boolean;
    settingsChanged: string[];
    servicesAdded: CommInboundService[];
    servicesRemoved: CommInboundService[];
}

/**
 * Lock, apply what the scenario lacks, save, unlock.
 *
 * @param client - ADT client
 * @param name - Scenario name
 * @param changes - What to change
 * @param transport - Transport request (required when the package records changes)
 * @returns What was applied, or error
 */
export async function saveCommScenarioChanges(client: AdtRequestor, name: string, changes: CommScenarioChanges, transport?: string): AsyncResult<CommScenarioSaveResult, Error> {
    const scenarioName = comName(name);
    return withScenarioLock<CommScenarioSaveResult>(client, scenarioName, async (lockHandle) => {
        const [xml, readErr] = await readCommScenarioDocument(client, scenarioName);
        if (readErr) return err(readErr);
        if (xml === null) return err(new Error(`Communication scenario ${scenarioName} does not exist`));

        const [applied, applyErr] = applyCommScenarioChanges(xml, scenarioName, changes);
        if (applyErr) return err(applyErr);
        if (!applied.body) return ok({ ...applied.result, saved: false });

        const [, putErr] = await putScenarioDocument(client, scenarioName, applied.body, lockHandle, transport);
        if (putErr) return err(putErr);
        return ok({ ...applied.result, saved: true });
    });
}

/**
 * Apply changes to a scenario document (pure).
 *
 * @returns The new document (null when nothing changes) and what was applied, or error
 */
export function applyCommScenarioChanges(xml: string, name: string, changes: CommScenarioChanges): Result<{ body: string | null; result: Omit<CommScenarioSaveResult, 'saved'> }, Error> {
    const [current, parseErr] = parseCommScenario(xml, name);
    if (parseErr) return err(parseErr);
    const [doc, docErr] = safeParseXml(xml);
    if (docErr) return err(docErr);
    const root = doc.documentElement;
    const content = root?.getElementsByTagNameNS(SCO1_NS, 'content')[0];
    const container = content?.getElementsByTagNameNS(SCO1_NS, 'inboundServices')[0];
    if (!root || !content || !container) return err(new Error(`Communication scenario ${name} document has no sco1:inboundServices element`));

    const result: Omit<CommScenarioSaveResult, 'saved'> = { settingsChanged: [], servicesAdded: [], servicesRemoved: [] };

    // Settings
    if (changes.oauth && !current.inboundAuth.oauth2) {
        const [, setErr] = setChildText(content, 'ibOAuth2Auth', 'true');
        if (setErr) return err(setErr);
        result.settingsChanged.push('oauth2');
    }
    if (changes.scopeIndependent && current.scopeDependent) {
        const [, setErr] = setChildText(content, 'scopeDependent', 'false');
        if (setErr) return err(setErr);
        result.settingsChanged.push('scopeDependent');
    }

    // Removals
    const removeIds = new Set((changes.removeServices ?? []).map(comName));
    const rows = container.getElementsByTagNameNS(SCO1_NS, 'inboundService');
    for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        if (!row) continue;
        const listed = current.inboundServices.find(service => service.ibsId === rowText(row, 'ibsID'));
        if (!listed || !removeIds.has(listed.ibsId)) continue;
        container.removeChild(row);
        result.servicesRemoved.unshift(listed);
    }

    // Additions, numbered after the highest position left
    const listedIds = new Set(current.inboundServices.map(service => service.ibsId).filter(id => !removeIds.has(id)));
    let next = current.inboundServices.reduce((max, service) => Math.max(max, Number.parseInt(service.inboundId, 10) || 0), 0);
    for (const service of changes.addServices ?? []) {
        const ibsId = comName(service.ibsId);
        if (listedIds.has(ibsId)) continue;
        listedIds.add(ibsId);
        next++;
        const inboundId = String(next).padStart(INBOUND_ID_WIDTH, '0');
        const values: Record<(typeof ROW_FIELDS)[number], string> = { inboundID: inboundId, ibsID: ibsId, ibsType: service.ibsType, text: comName(service.binding) };
        const row = doc.createElementNS(SCO1_NS, 'sco1:inboundService');
        for (const field of ROW_FIELDS) {
            const element = doc.createElementNS(SCO1_NS, `sco1:${field}`);
            element.appendChild(doc.createTextNode(values[field]));
            row.appendChild(element);
        }
        container.appendChild(row);
        result.servicesAdded.push({ inboundId, ibsId, ibsType: service.ibsType, typeText: '', binding: comName(service.binding) });
    }

    const changed = result.settingsChanged.length > 0 || result.servicesAdded.length > 0 || result.servicesRemoved.length > 0;
    if (!changed) return ok({ body: null, result });

    // A scenario that lists inbound services must say it contains inbound communication
    if (result.servicesAdded.length > 0) setChildText(content, 'containsInbound', 'true');
    const links = root.getElementsByTagNameNS(ATOM_NS, 'link');
    for (let i = links.length - 1; i >= 0; i--) links[i]?.parentNode?.removeChild(links[i]!);
    return ok({ body: new XMLSerializer().serializeToString(doc), result });
}

function setChildText(parent: Element, localName: string, value: string): Result<void, Error> {
    for (let node = parent.firstChild; node; node = node.nextSibling) {
        const element = node as Element;
        if (element.localName !== localName || element.namespaceURI !== SCO1_NS) continue;
        while (element.firstChild) element.removeChild(element.firstChild);
        element.appendChild(element.ownerDocument.createTextNode(value));
        return ok(undefined);
    }
    return err(new Error(`Communication scenario document has no sco1:${localName} element`));
}

function rowText(row: Element, localName: string): string {
    return row.getElementsByTagNameNS(SCO1_NS, localName)[0]?.textContent?.trim() ?? '';
}
