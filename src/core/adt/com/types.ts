/**
 * Communication scenario (SCO1) types shared across the com files
 */

import type { IamPublishError } from '../iam/publish';

/** One inbound service listed on a scenario's Inbound tab */
export interface CommInboundService {
    /** Position on the scenario (0001, 0002, ...) */
    inboundId: string;
    /** SCO2 inbound service ID: <BINDING>_0001_G4BA (OData V4) or <BINDING>_IWSG (OData V2) */
    ibsId: string;
    /** G4BA (OData V4), IWSG (OData V2), ... */
    ibsType: string;
    /** SAP's type text (OData V4, OData V2) */
    typeText: string;
    /** The service binding behind the service (SAP stores the binding name as the row's text) */
    binding: string;
}

/** Inbound authentication methods a scenario supports */
export interface CommInboundAuth {
    basic: boolean;
    x509: boolean;
    oauth2: boolean;
}

export interface CommScenarioInfo {
    name: string;
    description: string;
    packageName: string;
    /** 1 = Customer */
    scenarioType: string;
    /** 1 = one instance per scenario and communication system */
    allowedInstances: string;
    scopeDependent: boolean;
    inboundAuth: CommInboundAuth;
    inboundServices: CommInboundService[];
    /** 'p' published, 'u' unpublished (any change since the last publish sets 'u') */
    publishStatus: string;
    published: boolean;
    /** The package records changes on transport requests (set by the client's read; absent when the check failed) */
    recordsChanges?: boolean;
    /** Request holding the scenario, null when none (set by the client's read; absent when the check failed) */
    transport?: string | null;
}

/** An inbound service the scenario editor offers: SAP creates one (SCO2) when a binding is published */
export interface CommInboundServiceCandidate {
    ibsId: string;
    ibsType: string;
    binding: string;
}

export type CommStepStatus = 'DONE' | 'SKIPPED' | 'PLANNED';

export interface EnsureCommScenarioOptions {
    scenarioName: string;
    /** Required when the scenario does not exist yet; an existing scenario in another package is refused */
    packageName?: string;
    /** Set on create only (cut to 60 characters) */
    description?: string;
    transport?: string;
    /** Create the scenario when it is missing (default false: a missing scenario is an error) */
    create?: boolean;
    /** Turn on OAuth 2.0 as an inbound authentication method (never turned off) */
    oauth?: boolean;
    /** Service bindings whose inbound services to list (each must be published) */
    addBindings?: string[];
    /** Service bindings whose inbound services to take off the scenario */
    removeBindings?: string[];
    /** Publish locally when anything changed or the scenario is not published (default true) */
    publish?: boolean;
    /** Publish even when nothing changed and the scenario reads published */
    forcePublish?: boolean;
    /** Read and plan only: nothing is written or published; steps read PLANNED */
    dryRun?: boolean;
    /** Overall time limit of the call; the publish wait gets what is left */
    deadlineMs?: number;
}

export interface CommScenarioResult {
    name: string;
    created: boolean;
    /** Anything was written (create, settings, services); a publish alone is no change */
    changed: boolean;
    /** An existing scenario's description differs from the one asked for (not changed) */
    descriptionDiffers: boolean;
    /** Settings changed: oauth2 turned on, scopeDependent turned off */
    settingsChanged: string[];
    servicesAdded: CommInboundService[];
    servicesRemoved: CommInboundService[];
    /** Bindings asked for that were already listed */
    servicesAlreadyListed: string[];
    /** Bindings asked to be removed that were not listed */
    servicesNotListed: string[];
    published: boolean;
    publishStatus: string;
    /** The scenario as read after the run (as planned with dryRun) */
    scenario: CommScenarioInfo | null;
    steps: { create: CommStepStatus; settings: CommStepStatus; services: CommStepStatus; publish: CommStepStatus };
    /** The publish failed or did not finish after everything else was saved; the rest of the result stands */
    publishError?: IamPublishError;
}
