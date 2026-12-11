/**
 * Inbound services (SCO2) of service bindings — resolve a binding to the service a scenario lists
 *
 * SAP creates a binding's inbound service when the binding is published, and takes it away when the
 * binding is deleted. Its ID is <BINDING>_<VERSION>_G4BA for an OData V4 binding and <BINDING>_IWSG
 * for an OData V2 one (Madiba-Cloud-Dev, 2608). The ID is derived from the binding, then confirmed by
 * reading the SCO2 object; when that fails and the scenario exists, the scenario editor's value help
 * (which lists every offered service with the binding as its description) is asked instead.
 */

import type { AsyncResult } from '../../../types/result';
import { ok, err } from '../../../types/result';
import type { AdtRequestor } from '../types';
import type { ServiceBindingInfo } from '../businessservices/types';
import type { CommInboundServiceCandidate } from './types';
import { readServiceBinding } from '../businessservices/read';
import { safeParseXml } from '../../utils/xml';
import { checkResponse } from '../helpers';
import { SCO1_PATH, SCO2_NS, SCO2_PATH, comName, readComDocument } from './helpers';

const VALUE_HELP_PATH = `${SCO1_PATH}/inboundService/valueHelp`;
const NAMEDITEMS_ACCEPT = 'application/vnd.sap.adt.nameditems.v1+xml';
const NAMEDITEM_NS = 'http://www.sap.com/adt/nameditem';
const V4_SUFFIX = 'G4BA';
const V2_SUFFIX = 'IWSG';
const DEFAULT_SERVICE_VERSION = '0001';

/** Why a binding has no inbound service to list */
export type InboundServiceProblem = 'binding-missing' | 'not-published' | 'not-odata' | 'no-inbound-service';

/** A binding resolved to its inbound service, or the reason it cannot be listed */
export interface BindingInboundService {
    binding: string;
    bindingInfo: ServiceBindingInfo | null;
    service: CommInboundServiceCandidate | null;
    problem: InboundServiceProblem | null;
    /** Readable reason when problem is set */
    message: string;
}

/**
 * The inbound service ID SAP gives a published binding.
 *
 * @returns The SCO2 ID, or null for a binding that is not OData
 */
export function inboundServiceIdOf(binding: ServiceBindingInfo): string | null {
    const name = comName(binding.name);
    if (binding.odataVersion === 'V4') return `${name}_${binding.serviceVersion || DEFAULT_SERVICE_VERSION}_${V4_SUFFIX}`;
    if (binding.odataVersion === 'V2') return `${name}_${V2_SUFFIX}`;
    return null;
}

/**
 * Resolve a service binding to the inbound service a scenario can list.
 *
 * @param client - ADT client
 * @param bindingName - Service binding name
 * @param scenarioName - Existing scenario to ask the value help with (null: the scenario does not exist yet)
 * @returns The resolution (problem set when the binding cannot be listed), or error
 */
export async function resolveBindingInboundService(client: AdtRequestor, bindingName: string, scenarioName: string | null): AsyncResult<BindingInboundService, Error> {
    const binding = comName(bindingName);
    const [info, readErr] = await readServiceBinding(client, binding);
    if (readErr) return err(readErr);
    const result = (service: CommInboundServiceCandidate | null, problem: InboundServiceProblem | null, message: string): BindingInboundService => ({ binding, bindingInfo: info, service, problem, message });

    if (!info) return ok(result(null, 'binding-missing', `Service binding ${binding} does not exist`));
    const derivedId = inboundServiceIdOf(info);
    if (!derivedId) return ok(result(null, 'not-odata', `Service binding ${binding} is not an OData binding (${info.bindingType}); only OData V4 and V2 bindings have inbound services`));
    if (!info.published) return ok(result(null, 'not-published', `Service binding ${binding} is not published; a scenario can only list published bindings (publish it: catalyst adt binding create ${binding} --service-definition ${info.serviceDefinition})`));

    const [derived, derivedErr] = await readInboundService(client, derivedId);
    if (derivedErr) return err(derivedErr);
    if (derived) return ok(result({ ...derived, binding }, null, ''));

    if (scenarioName) {
        const [offered, offeredErr] = await findOfferedService(client, scenarioName, binding);
        if (offeredErr) return err(offeredErr);
        if (offered) return ok(result(offered, null, ''));
    }
    return ok(result(null, 'no-inbound-service', `Service binding ${binding} is published, but SAP has no inbound service ${derivedId} for it; republish the binding in ADT`));
}

/**
 * Read an inbound service (SCO2).
 *
 * @returns Its ID and type, null when it does not exist, or error
 */
export async function readInboundService(client: AdtRequestor, ibsId: string): AsyncResult<Omit<CommInboundServiceCandidate, 'binding'> | null, Error> {
    const id = comName(ibsId);
    const [xml, readErr] = await readComDocument(client, `${SCO2_PATH}/${encodeURIComponent(id.toLowerCase())}`, `inbound service ${id}`);
    if (readErr) return err(readErr);
    if (xml === null) return ok(null);

    const [doc, parseErr] = safeParseXml(xml);
    if (parseErr) return err(parseErr);
    const type = doc.getElementsByTagNameNS(SCO2_NS, 'type')[0]?.textContent?.trim() ?? '';
    if (!type) return err(new Error(`Inbound service ${id} response is not an inbound service document`));
    return ok({ ibsId: id, ibsType: type });
}

/**
 * The inbound services the scenario editor offers whose description (the binding) matches.
 *
 * @returns The offered service of the binding, null when none is offered, or error
 */
export async function findOfferedService(client: AdtRequestor, scenarioName: string, bindingName: string): AsyncResult<CommInboundServiceCandidate | null, Error> {
    const binding = comName(bindingName);
    const [response, requestErr] = await client.request({
        method: 'GET',
        path: VALUE_HELP_PATH,
        params: { name: `${binding}*`, data: comName(scenarioName) },
        headers: { 'Accept': NAMEDITEMS_ACCEPT },
    });
    const [text, checkErr] = await checkResponse(response, requestErr, `Failed to look up the inbound service of ${binding}`);
    if (checkErr) return err(checkErr);

    const [doc, parseErr] = safeParseXml(text);
    if (parseErr) return err(parseErr);
    const items = doc.getElementsByTagNameNS(NAMEDITEM_NS, 'namedItem');
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item) continue;
        const description = item.getElementsByTagNameNS(NAMEDITEM_NS, 'description')[0]?.textContent?.trim() ?? '';
        if (comName(description) !== binding) continue;
        const ibsId = item.getElementsByTagNameNS(NAMEDITEM_NS, 'name')[0]?.textContent?.trim() ?? '';
        const [service, readErr] = await readInboundService(client, ibsId);
        if (readErr) return err(readErr);
        if (service) return ok({ ...service, binding });
    }
    return ok(null);
}
