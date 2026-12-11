/**
 * Read communication scenario and resolve binding methods
 */

import type { AsyncResult } from '../../../types/result';
import type { AdtRequestor, BindingInboundService, CommScenarioInfo } from '../../../core/adt';
import type { ClientState } from '../../types';
import { ok, err } from '../../../types/result';
import * as adt from '../../../core/adt';

export async function readCommScenario(state: ClientState, requestor: AdtRequestor, scenarioName: string): AsyncResult<CommScenarioInfo> {
    if (!state.session) return err(new Error('Not logged in'));

    const [scenario, readErr] = await adt.readCommScenario(requestor, scenarioName);
    if (readErr) return err(readErr);
    if (!scenario) return err(new Error(`Communication scenario ${adt.comName(scenarioName)} does not exist`));

    // The transport is extra information: a failed check leaves it out rather than failing the read
    const [transport, transportErr] = await adt.readCommScenarioTransport(requestor, scenarioName);
    if (transportErr) return ok(scenario);
    return ok({ ...scenario, recordsChanges: transport.recordsChanges, transport: transport.transport });
}

// The inbound service a scenario would list for the binding (scenarioName: an existing scenario, for SAP's value help)
export async function resolveBindingInboundService(state: ClientState, requestor: AdtRequestor, bindingName: string, scenarioName: string | null): AsyncResult<BindingInboundService> {
    if (!state.session) return err(new Error('Not logged in'));
    return adt.resolveBindingInboundService(requestor, bindingName, scenarioName);
}
