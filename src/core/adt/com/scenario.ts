/**
 * Communication scenario (SCO1) — create, read and parse
 *
 * Endpoints and the document were taken from ADT discovery and an existing scenario on
 * Madiba-Cloud-Dev (2608), then verified by a create/save/publish/delete round trip.
 * SAP's create refuses a partial document ("System expected the element ..."), so a create
 * sends the full content element sequence with the editor's defaults. A create in a cloud
 * package keeps scopeDependent false; a $TMP probe came back true, so the caller's save re-checks.
 */

import type { AsyncResult, Result } from '../../../types/result';
import { ok, err } from '../../../types/result';
import type { AdtRequestor } from '../types';
import type { CommInboundService, CommScenarioInfo } from './types';
import { escapeXml, safeParseXml } from '../../utils/xml';
import { ADTCORE_NS, SCO1_NS, comDescription, comName, createScenarioDocument, readComDocument, scenarioPath } from './helpers';

const PUBLISHED_STATUS = 'p';
// Overview defaults of the ADT editor (and of ZBEACON_COM on Madiba and CAA)
const CUSTOMER_SCENARIO_TYPE = '1';
const ONE_INSTANCE_PER_SYSTEM = '1';
const DEFAULT_PSE = 'SSLC_CUSTOMER_DEFAULT';
const DEFAULT_OAUTH2_CLIENT_PROFILE = 'SAP_APS_COM_A4C_CSCN_SCP';

/**
 * Build the create document of a scenario: inbound only, Basic and X.509 on (as the editor
 * pre-ticks them), OAuth 2.0 as asked, no services.
 *
 * @param name - Scenario name
 * @param packageName - Target package
 * @param description - Description (cut to 60 characters)
 * @param oauth - Turn on OAuth 2.0 for inbound communication
 * @returns The XML document
 */
export function buildScenarioDocument(name: string, packageName: string, description: string, oauth: boolean): string {
    const id = escapeXml(comName(name));
    const bool = (value: boolean): string => (value ? 'true' : 'false');
    return `<?xml version="1.0" encoding="UTF-8"?>
<sco1:sco1 xmlns:sco1="${SCO1_NS}" xmlns:adtcore="${ADTCORE_NS}" adtcore:description="${escapeXml(comDescription(description || comName(name)))}" adtcore:language="EN" adtcore:name="${id}" adtcore:type="SCO1" adtcore:masterLanguage="EN">
<adtcore:packageRef adtcore:name="${escapeXml(comName(packageName))}"/>
<sco1:content>
<sco1:publishIndicator>false</sco1:publishIndicator>
<sco1:abapLanguageVersion>5</sco1:abapLanguageVersion>
<sco1:communicationScenarioID>${id}</sco1:communicationScenarioID>
<sco1:communicationScenarioType>${CUSTOMER_SCENARIO_TYPE}</sco1:communicationScenarioType>
<sco1:scopeDependent>false</sco1:scopeDependent>
<sco1:scopeStatus>1</sco1:scopeStatus>
<sco1:scopeStatusText/>
<sco1:containsInbound>true</sco1:containsInbound>
<sco1:containsOutbound>false</sco1:containsOutbound>
<sco1:allowedInstances>${ONE_INSTANCE_PER_SYSTEM}</sco1:allowedInstances>
<sco1:badiClassDeploy/>
<sco1:badiClassRuntime/>
<sco1:allowCreateByKey>false</sco1:allowCreateByKey>
<sco1:ibBasicAuth>true</sco1:ibBasicAuth>
<sco1:ibX509Auth>true</sco1:ibX509Auth>
<sco1:ibOAuth2Auth>${bool(oauth)}</sco1:ibOAuth2Auth>
<sco1:ibTrustPseID>${DEFAULT_PSE}</sco1:ibTrustPseID>
<sco1:ibSignPseID/>
<sco1:ibEncryptPseID/>
<sco1:ibRoleID/>
<sco1:ibSapManagedUserName/>
<sco1:dbmsUserRequired>false</sco1:dbmsUserRequired>
<sco1:obNoneAuth>false</sco1:obNoneAuth>
<sco1:obBasicAuth>true</sco1:obBasicAuth>
<sco1:obX509Auth>true</sco1:obX509Auth>
<sco1:obOAuth1Auth>false</sco1:obOAuth1Auth>
<sco1:obOAuth2Auth>false</sco1:obOAuth2Auth>
<sco1:obTrustPseID>${DEFAULT_PSE}</sco1:obTrustPseID>
<sco1:obSignPseID/>
<sco1:obEncryptPseID/>
<sco1:obAuthPseID>${DEFAULT_PSE}</sco1:obAuthPseID>
<sco1:obOAuth2MultiConfig>false</sco1:obOAuth2MultiConfig>
<sco1:obOAuth2ClientProfile>${DEFAULT_OAUTH2_CLIENT_PROFILE}</sco1:obOAuth2ClientProfile>
<sco1:obOAuth2GrantType>0</sco1:obOAuth2GrantType>
<sco1:obOAuth2TargetPath/>
<sco1:rootProperties/>
<sco1:inboundServices/>
<sco1:inboundServiceProperties/>
<sco1:outboundServices/>
<sco1:outboundServiceProperties/>
<commonAuthorization:auths xmlns:commonAuthorization="http://www.sap.com/aps/common/authorization"/>
</sco1:content>
</sco1:sco1>`;
}

/**
 * Create a communication scenario (no services yet).
 *
 * @returns The scenario as created, or error
 */
export async function createCommScenarioObject(
    client: AdtRequestor,
    name: string,
    packageName: string,
    description: string,
    oauth: boolean,
    transport?: string
): AsyncResult<CommScenarioInfo, Error> {
    const scenarioName = comName(name);
    const body = buildScenarioDocument(scenarioName, packageName, description, oauth);
    const [created, createErr] = await createScenarioDocument(client, scenarioName, body, transport);
    if (createErr) return err(createErr);
    return parseCommScenario(created, scenarioName);
}

/**
 * Read a communication scenario's document.
 *
 * @returns The XML, null when the scenario does not exist, or error
 */
export async function readCommScenarioDocument(client: AdtRequestor, name: string): AsyncResult<string | null, Error> {
    return readComDocument(client, scenarioPath(name), `communication scenario ${comName(name)}`);
}

/**
 * Read a communication scenario.
 *
 * @returns The scenario, null when it does not exist, or error
 */
export async function readCommScenario(client: AdtRequestor, name: string): AsyncResult<CommScenarioInfo | null, Error> {
    const [xml, readErr] = await readCommScenarioDocument(client, name);
    if (readErr) return err(readErr);
    if (xml === null) return ok(null);
    return parseCommScenario(xml, comName(name));
}

/**
 * Parse a communication scenario document.
 *
 * @param xml - Blues XML
 * @param name - Scenario name (for error messages)
 * @returns The scenario or error
 */
export function parseCommScenario(xml: string, name: string): Result<CommScenarioInfo, Error> {
    const [doc, parseErr] = safeParseXml(xml);
    if (parseErr) return err(parseErr);
    const root = doc.documentElement;
    if (!root || root.namespaceURI !== SCO1_NS || root.localName !== 'sco1') return err(new Error(`Communication scenario ${name} response is not a communication scenario document`));
    const content = root.getElementsByTagNameNS(SCO1_NS, 'content')[0];
    if (!content) return err(new Error(`Communication scenario ${name} document has no sco1:content element`));

    const inboundServices: CommInboundService[] = [];
    const rows = content.getElementsByTagNameNS(SCO1_NS, 'inboundService');
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row) continue;
        inboundServices.push({
            inboundId: childText(row, 'inboundID'),
            ibsId: childText(row, 'ibsID'),
            ibsType: childText(row, 'ibsType'),
            typeText: childText(row, 'ibsTypeText'),
            binding: childText(row, 'text'),
        });
    }

    const packageRef = root.getElementsByTagNameNS(ADTCORE_NS, 'packageRef')[0];
    const publishStatus = childText(content, 'publishStatus');
    return ok({
        name: root.getAttributeNS(ADTCORE_NS, 'name') || name,
        description: root.getAttributeNS(ADTCORE_NS, 'description') ?? '',
        packageName: packageRef?.getAttributeNS(ADTCORE_NS, 'name') ?? '',
        scenarioType: childText(content, 'communicationScenarioType'),
        allowedInstances: childText(content, 'allowedInstances'),
        scopeDependent: childText(content, 'scopeDependent') === 'true',
        inboundAuth: {
            basic: childText(content, 'ibBasicAuth') === 'true',
            x509: childText(content, 'ibX509Auth') === 'true',
            oauth2: childText(content, 'ibOAuth2Auth') === 'true',
        },
        inboundServices,
        publishStatus,
        published: publishStatus === PUBLISHED_STATUS,
    });
}

// Text of the first child element of that name directly under the parent ('' when none)
function childText(parent: Element, localName: string): string {
    for (let node = parent.firstChild; node; node = node.nextSibling) {
        const element = node as Element;
        if (element.localName === localName && element.namespaceURI === SCO1_NS) return element.textContent?.trim() ?? '';
    }
    return '';
}
