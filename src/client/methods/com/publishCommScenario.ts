/**
 * Publish communication scenario method (waits for SAP's ~2 min publish)
 */

import type { AsyncResult } from '../../../types/result';
import type { AdtRequestor, IamPublishOptions } from '../../../core/adt';
import { IamPublishError } from '../../../core/adt';
import type { ClientState } from '../../types';
import { err } from '../../../types/result';
import * as adt from '../../../core/adt';

export async function publishCommScenario(state: ClientState, requestor: AdtRequestor, scenarioName: string, options?: IamPublishOptions): AsyncResult<string, IamPublishError> {
    if (!state.session) return err(new IamPublishError('Not logged in', 'sco1', adt.comName(scenarioName), 'request', null));
    return adt.publishCommScenario(requestor, scenarioName, options);
}
