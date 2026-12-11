/**
 * ADT Operations Module
 *
 * Low-level operations for SAP ADT:
 * - CRAUD: Create, Read, Activate, Update, Delete
 * - Discovery: Packages, tree browsing, transports
 * - Data preview: Table/view queries
 * - Search: Object search, where-used analysis
 *
 * One function per file pattern.
 */

// Types and configuration (shared across module)
export type { AdtRequestor, ObjectConfig, ConfiguredExtension, UpsertResult, ObjectKind, ContainerConfig, SourceFormat, AffJsonRules, AffJsonDefault, LockTarget } from './types';
export {
    OBJECT_CONFIG_MAP,
    FUNCTION_GROUP_CONFIG,
    SOURCE_FORMAT_MEDIA_TYPES,
    ObjectTypeLabel,
    getConfigByExtension,
    getConfigByType,
    getAllExtensions,
    getAllTypes,
    isExtensionSupported,
} from './types';

// Read operations
export { readObject } from './craud/read';
export { objectExists } from './craud/objectExists';
export type { ObjectMetadata, ObjectWithContent } from './craud/read';

// Activation
export type { ActivationResult, ActivationMessage, ActivationReference } from './craud/activation';

// Multi-delete
export type { DeleteResult, ExternalReference } from './craud/multiDelete';
export { ExternalReferencesError, multiDeleteObjects } from './craud/multiDelete';

// Syntax Check
export type { CheckResult } from './craud/syntaxCheck';

// Discovery types
export type { TreeResponse, PackageNode, FolderNode, ObjectNode, UnsupportedObjectNode } from './discovery/tree';
export type { Package, GetPackagesOptions } from './discovery/packages';
export type { Transport } from './transports/transports';

// Preview types
export type { DataFrame, ColumnInfo } from './data_extraction/previewParser';
export type { DistinctResult } from './data_extraction/distinct';

// Inactive objects types
export type { InactiveEntry, InactiveObject, InactiveTransport, InactiveRef } from './discovery/inactiveObjects';

// Search types
export type { SearchResult, SearchOptions } from './discovery/searchObjects';
export type { Dependency } from './discovery/whereUsed';

// Lock management
export { lockObject, unlockObject, acquireLock, releaseLock } from './craud/lock';
export { withLock } from './craud/withLock';
export { objectLockTarget } from './helpers';

// Function groups and containers (function modules, function group includes)
export {
    containerFromUri,
    containerFromIncludeName,
    groupFromUri,
    groupFromMainProgramName,
    isGeneratedInclude,
    isFunctionGroup,
    isFunctionGroupInclude,
    ensureFunctionGroup,
    prepareFunctionGroups,
    withFunctionGroupParts,
    FUNCTION_GROUP_UPSERT_ORDER,
    refuseGeneratedInclude,
    withIncludeHint,
    splitGroupParts,
    isOwnGroupReference,
    owningGroupInSet,
    rollUpGroupParts,
    oneAtATimePerGroup,
} from './functionGroup';
export { resolveContainers } from './craud/resolveContainers';
export { getFunctionGroupParts } from './discovery/functionGroupParts';
export type { FunctionGroupParts, FunctionGroupPart } from './discovery/functionGroupParts';

// Object attributes (title, program authorization group)
export { readObjectAttributes, writeObjectAttributes, ATTRIBUTE_EXTENSIONS } from './attributes';
export type { ObjectAttributes, ObjectAttributesInfo, ObjectAttributesWriteResult } from './attributes';

// Content comparison (form objects semantically, AFF JSON as values, DDIC DDL ignoring re-layout, other sources line by line)
export { contentEquivalent } from './craud/contentEquivalent';
export { affJsonDescription, affJsonEquivalent, requireAffJsonPaths, refuseInvalidAffSource } from './aff';

// Write operations
export { createObject } from './craud/create';
export { updateObject } from './craud/update';
export { readClassInclude, updateClassInclude, classIncludeExists, createClassInclude } from './craud/classInclude';
export type { ClassIncludeType } from './craud/classInclude';
export { deleteObject } from './craud/delete';

// Activation
export { activateObjects, activateByReferences } from './craud/activation';

// API release (CDS / DDLS C1 contract)
export { getApiReleaseState } from './craud/apirelease/getState';
export { releaseApi, unreleaseApi } from './craud/apirelease/release';
export { updateApiReleaseVisibility } from './craud/apirelease/visibility';
export type { ApiReleaseVisibilityOptions } from './craud/apirelease/visibility';
export type { ApiReleaseState, ApiReleaseResult, ApiReleaseStatus, ApiReleaseValidationMessage, ApiReleaseVisibility, ApiReleaseVisibilityResult } from './craud/apirelease/types';

// Syntax Check
export { checkSyntax } from './craud/syntaxCheck';

// Refactoring
export { changePackage } from './refactoring/changePackage';
export { MOVE_ONLY_EXTENSIONS } from './refactoring/moveTargets';
export type { ChangePackageResult, ChangePackageStatus, ChangePackageOptions } from './refactoring/changePackage';

// Discovery operations
export { getPackages } from './discovery/packages';
export { getTree } from './discovery/tree';
export { getPackageStats } from './discovery/tree/packageStats';
export { getTransports } from './transports/transports';
export { getUserTransports } from './transports/getUserTransports';
export type { UserTransport, UserTransportFilters, TransportStatus } from './transports/getUserTransports';

// Inactive objects
export { getInactiveObjects } from './discovery/inactiveObjects';

// Data preview operations
export { previewData } from './data_extraction/dataPreview';
export { freestyleQuery } from './data_extraction/freestyle';
export { getDistinctValues } from './data_extraction/distinct';
export { countRows } from './data_extraction/count';

// Query builder (optional helper)
export { buildSQLQuery, queryFiltersToWhere, sortingsToOrderBy, fieldsToGroupbyClause } from './data_extraction/queryBuilder';
export type { DataPreviewQuery, QueryFilter, BasicFilter, BetweenFilter, ListFilter, Sorting, Aggregation, Parameter } from './data_extraction/queryBuilder';

// Search operations
export { searchObjects } from './discovery/searchObjects';
export { findWhereUsed, isUnmappedExtension } from './discovery/whereUsed';

// Transport management
export { createTransport, MultipleTransportTargetsError } from './transports/createTransport';
export type { TransportConfig, TransportType } from './transports/createTransport';
export { getTransportTargets } from './transports/getTransportTargets';
export type { TransportTarget } from './transports/getTransportTargets';
export { deleteTransport } from './transports/deleteTransport';
export { removeFromTransport } from './transports/removeFromTransport';
export type { TransportObject } from './transports/removeFromTransport';
export { getTransportContents } from './transports/getTransportContents';
export { viewTransportObjects } from './transports/viewTransportObjects';
export type { TaskContents } from './transports/parseTransportTasks';

// Diff operations
export { gitDiff } from './craud/gitDiff';
export type { DiffResult, DiffHunk, SimpleDiffHunk, ModifiedDiffHunk } from './craud/gitDiff';

// Business services (service bindings)
export { validateServiceBinding } from './businessservices/validate';
export { createServiceBindingObject } from './businessservices/create';
export { activateServiceBinding } from './businessservices/activate';
export { publishServiceBinding, unpublishServiceBinding } from './businessservices/publish';
export { deleteServiceBinding } from './businessservices/delete';
export { defaultBindingCategory, INA_BINDING_TYPE } from './businessservices/helpers';
export { readServiceBinding, parseServiceBinding } from './businessservices/read';
export type {
    CreateServiceBindingOptions,
    ServiceBindingResult,
    ServiceBindingType,
    ServiceBindingVersion,
    ServiceBindingCategory,
    ServiceBindingInfo,
    ServiceBindingSteps,
    ServiceBindingStepStatus,
} from './businessservices/types';

// Cloud IAM (IAM apps, business catalogs, role templates)
export {
    createIamAppObject,
    readIamApp,
    parseIamApp,
    resolveIamServices,
    saveIamAppChanges,
    ensureIamAppMigrated,
    needsMigration,
    isCustomerExtApp,
    applyIamAppChanges,
    serviceRefOf,
    publishIamApp,
    MIGRATED_STATUS,
} from './iam/app';
export type { IamAppChanges, IamAppSaveResult, IamAppDocumentAdditions } from './iam/app';
export {
    readIamAuthObjectDetail,
    proposeIamAppRestrictions,
    authItemMatches,
    hasIamAuthorization,
    hasIamRestriction,
    checkIamAuthorization,
    unlistedIamAuthFields,
} from './iam/appAuthorizations';
export type { IamAuthObjectDetail, IamAuthorizationAddition } from './iam/appAuthorizations';
export { iamName, iamDescription, requireSamePackage } from './iam/helpers';
export {
    createBusinessCatalogObject,
    readBusinessCatalog,
    parseBusinessCatalog,
    readCatalogAssignments,
    parseCatalogAssignments,
    createCatalogAssignment,
    publishBusinessCatalog,
} from './iam/catalog';
export { nextAssignmentName, createNumberedAssignment, assignmentOwnerNameError, ASSIGNMENT_NAME_MAX_LENGTH, ASSIGNMENT_OWNER_MAX_LENGTH } from './iam/assignmentName';
export type { NumberedAssignment } from './iam/assignmentName';
export { splitServiceName, isServiceListed } from './iam/serviceName';
export {
    createRoleTemplateObject,
    readRoleTemplate,
    parseRoleTemplate,
    readRoleTemplateCatalogs,
    parseRoleTemplateCatalogs,
    createRoleTemplateCatalogAssignment,
    publishRoleTemplate,
} from './iam/roleTemplate';
export { publishAndWait, publishingStatusText, IamPublishError } from './iam/publish';
export type { IamPublishFailure, IamPublishRequest, PublishableKind } from './iam/publish';

// Communication scenarios (SCO1) and the inbound services (SCO2) of service bindings
export { comName, comDescription } from './com/helpers';
export { buildScenarioDocument, createCommScenarioObject, readCommScenario, readCommScenarioDocument, parseCommScenario } from './com/scenario';
export { inboundServiceIdOf, resolveBindingInboundService, readInboundService, findOfferedService } from './com/inboundService';
export type { BindingInboundService, InboundServiceProblem } from './com/inboundService';
export { saveCommScenarioChanges, applyCommScenarioChanges } from './com/save';
export type { CommScenarioChanges, CommScenarioSaveResult } from './com/save';
export { publishCommScenario } from './com/publish';
export { readCommScenarioTransport } from './com/transport';
export type { CommScenarioTransport } from './com/transport';
export type {
    CommInboundService,
    CommInboundAuth,
    CommScenarioInfo,
    CommInboundServiceCandidate,
    CommStepStatus,
    EnsureCommScenarioOptions,
    CommScenarioResult,
} from './com/types';
export { deleteIamObject, isStillAssigned } from './iam/delete';
export { findIamAppsUsingBindings } from './iam/bindingUsage';
export type {
    IamServiceType,
    IamObjectKind,
    IamServiceRef,
    IamAppService,
    IamAppAuthorization,
    IamAuthFieldsLeftOpen,
    IamAuthFieldRange,
    IamAuthFieldValues,
    IamAppAuthItem,
    IamAppRestriction,
    IamAppInfo,
    IamPublishStatus,
    IamPublishOptions,
    CreateIamAppOptions,
    IamStepStatus,
    IamCreateOutcome,
    IamAppResult,
    CatalogAppAssignment,
    BusinessCatalogInfo,
    CreateBusinessCatalogOptions,
    BusinessCatalogResult,
    RoleTemplateCatalogAssignment,
    RoleTemplateInfo,
    CreateRoleTemplateOptions,
    RoleTemplateResult,
    IamAppBindingUsage,
    IamBindingUsageScan,
    FindIamAppsUsingBindingsOptions,
} from './iam/types';

// Generic deletion service (objects without a lockable URI, e.g. app variants)
export { checkDeletion, parseDeletionCheck } from './deletion/checkDeletion';
export { deleteByUri, parseDeletionResult } from './deletion/deleteByUri';
export { appVariantUri } from './deletion/appVariant';
export type { DeletionCheckResult, DeletionResult, DeletionMessage } from './deletion/types';

// MDA app generator (UIAD, app variant, InA SRVD/SRVB, IAM app for an analytical query)
export {
    generateMdaApp,
    parseGeneratedObjects,
    previewMdaApp,
    parseMdaPreview,
    validateMdaApp,
    parseValidationMessages,
    classifyMdaValidation,
    buildMdaContent,
} from './generators';
export type {
    MdaAppOptions,
    MdaObjectKind,
    MdaValidationMessage,
    MdaAppValidation,
    MdaGeneratedObject,
    MdaAppPreview,
    MdaStepStatus,
    MdaGenerateResult,
} from './generators';

// Class run (IF_OO_ADT_CLASSRUN, stateless)
export { runClass } from './classrun';
export type { RunClassOptions } from './classrun';

// Packages
export { createPackage, readPackageSettings, parsePackageSettings } from './packages/createPackage';
export type { CreatePackageOptions, CreatePackageResult, PackageSettings } from './packages/createPackage';

// Text elements (text symbols, selection texts, list headings)
export { readTextElements } from './textelements/readTextElements';
export { writeTextElements } from './textelements/writeTextElements';
export type { TextElementsWriteResult } from './textelements/writeTextElements';
export { resolveTextElementsOwner } from './textelements/resolveTextElementsOwner';
export { activateTextElements, textElementsReference } from './textelements/activateTextElements';
export { parseTextElements } from './textelements/parseTextElements';
export { serializeTextElements, canonicalTextElements, textElementsEquivalent } from './textelements/serializeTextElements';
export { validateTextElements } from './textelements/validateTextElements';
export { TEXT_ELEMENTS_KINDS, TEXT_ELEMENTS_EXTENSION } from './textelements/types';
export type { TextElementsOwner, TextElementsOwnerKind, TextElementsPart, TextElementsParts, TextElementEntry } from './textelements/types';

// ABAP Unit
export { runUnitTests } from './abapunit/runUnitTests';
export { getUnitTestMetadata } from './abapunit/getUnitTestMetadata';
export { UNIT_TEST_RISK_LEVELS, UNIT_TEST_DURATIONS, DEFAULT_UNIT_TEST_RISK_LEVELS, DEFAULT_UNIT_TEST_DURATIONS } from './abapunit/types';
export type { UnitTestMetadata } from './abapunit/getUnitTestMetadata';
export type {
    UnitTestRunOptions,
    UnitTestRunResult,
    UnitTestSummary,
    UnitTestProgram,
    UnitTestClass,
    UnitTestMethod,
    UnitTestMethodStatus,
    UnitTestAlert,
    UnitTestAlertKind,
    UnitTestStackEntry,
    UnitTestRiskLevel,
    UnitTestDuration,
} from './abapunit/types';

// ATC (ABAP Test Cockpit)
export { runAtc } from './atc/runAtc';
export { getAtcCustomizing } from './atc/getAtcCustomizing';
export type { AtcCustomizing } from './atc/getAtcCustomizing';
export type { AtcRunOptions, AtcRunProgress, AtcRunResult, AtcSummary, AtcObject, AtcFinding, AtcFindingLocation } from './atc/types';
