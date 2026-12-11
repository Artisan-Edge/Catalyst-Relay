# Changelog - v0.15.1

## Release Date

December 10, 2026

## Overview

Adds communication scenario (SCO1) support: create or update a scenario, list the inbound services of service bindings on it, and publish it locally. `createIamApp` now also turns on the access flags SAP's restriction-type proposal sets for restriction types the app already has.

## Breaking Changes

None. One existing behavior changes, described under **IAM app restriction flags**: `createIamApp` can now write a restriction type that was already on the app, and its result has a new `restrictionsUpdated` field.

## What's New

### Communication scenarios (SCO1)

**Why:** a service binding is only reachable from a communication arrangement once its inbound service (SCO2) is listed on a communication scenario. Relay could not create or edit scenarios.

New client methods:

- **`ensureCommScenario(options)`** creates or updates a scenario and publishes it locally. Options: `scenarioName`, `packageName`, `description` (create only, cut to 60 characters), `transport`, `create`, `oauth`, `addBindings`, `removeBindings`, `publish`, `forcePublish`, `dryRun` and `deadlineMs`.
  - **A missing scenario is an error unless `create` is set**, and creating needs `packageName`. An existing scenario in another package than requested is refused.
  - **Bindings are checked first.** Every binding in `addBindings` must resolve to a published inbound service before anything is written, so a bad binding leaves no half-made scenario.
  - **Settings:** `oauth` turns OAuth 2.0 on as an inbound authentication method (never turned off). A newly created scenario is saved with `scopeDependent` off.
  - **Idempotent:** services already listed and settings already in place are skipped and reported (`servicesAlreadyListed`, `servicesNotListed` for removals). Nothing is removed unless `removeBindings` asks for it. Each save re-checks the document under the lock.
  - **Publish:** runs only when something changed or the scenario is not published (`forcePublish` overrides). A publish that fails or times out is returned as `publishError` beside the result, not instead of it. `deadlineMs` limits the whole call.
  - **`dryRun`** reads and plans only: nothing is written or published and the steps read `PLANNED`.
  - **Result:** `created`, `changed`, `descriptionDiffers`, `settingsChanged`, `servicesAdded`, `servicesRemoved`, `servicesAlreadyListed`, `servicesNotListed`, `published`, `publishStatus`, `scenario` and `steps` (`create`, `settings`, `services`, `publish`).
- **`readCommScenario(scenarioName)`** returns a `CommScenarioInfo`: description, package, authentication methods, inbound services, publish status, and (when the check succeeds) whether the package records changes and which transport holds the scenario.
- **`publishCommScenario(scenarioName, options?)`** publishes locally and waits for the result. It returns `IamPublishError` on failure, like the IAM publishes. SAP takes about two minutes.
- **`resolveBindingInboundService(bindingName, scenarioName)`** returns the inbound service a scenario would list for a binding, or why it cannot (`InboundServiceProblem`: missing or unpublished).

**Transports:** a scenario in a package that records changes needs a transport. Relay explains SAP's "Parameter corrNr could not be found" (a transport is required) and the `S_ABPLNGVS` refusal for `$TMP`.

**Types exported from the package root:** `CommInboundService`, `CommInboundAuth`, `CommScenarioInfo`, `CommInboundServiceCandidate`, `CommStepStatus`, `EnsureCommScenarioOptions`, `CommScenarioResult`, `BindingInboundService`, `InboundServiceProblem` and `PublishableKind`.

### IAM app restriction flags

- When SAP's restriction-type proposal sets an access flag (`writeAccess`, `readAccess`, `f4Access`) true on a restriction type the app already has, `createIamApp` now turns that flag on. Before, only missing types were added and existing types kept their flags.
- **Flags are never turned off**, and the text of the type is kept. No save is made when nothing differs.
- **New result field:** `restrictionsUpdated` lists the types written this way. `steps.restrictions` reads `DONE` when types were added or updated.
- **Verified after saving:** the re-read now also fails the call if a flag relay turned on reads back false.

## Technical Details

- New `src/core/adt/com/` module: `scenario.ts` (create, read, parse), `save.ts` (locked full-document save), `inboundService.ts` (binding to inbound service via SCO2: `<SRVB>_<ver>_G4BA` for OData V4, `<SRVB>_IWSG` for OData V2, with a value help fallback), `publish.ts` (`$publish?communicationScenarioID=`), `transport.ts` (transport lookup through the transport check), `helpers.ts` and `types.ts`.
- New `src/client/methods/com/` (`ensureCommScenario`, `readCommScenario`, `publishCommScenario`), wired into `ADTClient` in `src/client/client.ts`; `resolveBindingInboundService` is added to the client alongside them.
- `src/core/adt/iam/publish.ts`: `publishAndWait`, `publishingStatusText` and `IamPublishError` accept the new `PublishableKind` (`IamObjectKind | 'sco1'`). A scenario publish answers in the `http://www.sap.com/com/sco1` namespace.
- `src/core/adt/iam/appAuthorizations.ts`: `upgradedIamRestrictions`, `lostIamRestrictionFlags` and `setIamRestrictionFlags`; `appendIamRestrictions` shares one flag list.
- `src/core/adt/iam/app.ts`: the second locked pass writes added and updated restriction types together; `verifyAdded` became `verifySaved`.
- Exports added to `src/core/adt/index.ts` and `src/index.ts`.
- Tests: new `commScenario.test.ts` with fixtures captured on Madiba-Cloud-Dev, and new cases in `iamAppAuth.test.ts`. These tests were not run for this changelog.
- Docs: `docs/sap-adt.md` restriction-type notes updated for the flag upgrade.

## Commits Included

- 4bd09c1 - [UPDATE] Add valuehelp to IAM app authorizations
- c797a0c - [UPDATE] Communication scenarios (SCO1): ensureCommScenario, readCommScenario, publishCommScenario, resolveBindingInboundService
