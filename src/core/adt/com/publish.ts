/**
 * Communication scenario "Publish Locally"
 *
 * Same contract as an IAM publish: a stateless, synchronous POST that answers after about two
 * minutes with publishingStatus/publishingStatusText ('p' when done), here in the sco1 namespace.
 * The template ADT discovery advertises names the parameter `name`; SAP wants communicationScenarioID.
 * Unlike an IAM object, a scenario's publishStatus is a signal: 'u' after create or any save, 'p' after a publish.
 */

import type { AsyncResult } from '../../../types/result';
import type { AdtRequestor } from '../types';
import type { IamPublishOptions } from '../iam/types';
import type { IamPublishError } from '../iam/publish';
import { publishAndWait } from '../iam/publish';
import { SCO1_PATH, comName } from './helpers';

const PUBLISH_PATH = `${SCO1_PATH}/$publish`;
const PUBLISHING_CONTENT_TYPE = 'application/vnd.sap.adt.com.publishing+xml';
const PUBLISHED_STATUS = 'p';

/**
 * Publish a communication scenario locally and wait for it.
 *
 * @returns The final publishingStatusText or IamPublishError (kind 'sco1')
 */
export async function publishCommScenario(client: AdtRequestor, name: string, options?: IamPublishOptions): AsyncResult<string, IamPublishError> {
    const scenarioName = comName(name);
    return publishAndWait(client, {
        kind: 'sco1',
        name: scenarioName,
        path: PUBLISH_PATH,
        params: { communicationScenarioID: scenarioName },
        accept: `${PUBLISHING_CONTENT_TYPE}, */*`,
        doneStatuses: [PUBLISHED_STATUS],
    }, options);
}
