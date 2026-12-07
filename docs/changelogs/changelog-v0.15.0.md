# Changelog - v0.15.0

## Release Date

December 7, 2026

## Overview

`createIamApp` can now add authorizations to an IAM app, along with the restriction types SAP proposes for them. Where-used now reports referencers of types relay has no config for, so a delete can no longer remove an object that something unconfigured (such as a table type) still uses.

## Breaking Changes

None. Two existing behaviors change, both described under **Where-used and deletes**: where-used results contain new `adt:<type>` entries, and some deletes that used to succeed now fail with `ExternalReferencesError`.

## What's New

### IAM app authorizations

- **`createIamApp({ authorizations })`** adds authorizations to the app's Authorizations tab. Each `IamAppAuthorization` is `{ authObject, openFields, fixedValues }`: `openFields` are left empty so a business role can restrict them, and `fixedValues` pin a field to a value (for example an activity).
- **Add-only:** nothing on the app is removed or changed. An authorization already on the app (an item of the same object with the same fixed values and every open field) is skipped, so re-running the call is safe. Items that match no request are kept and listed in `authorizationsNotRequested`.
- **Restriction types:** after the authorizations are saved, relay reads SAP's restriction-type proposal for the app and adds the proposed types the app lacks. Existing types keep their flags. Types on the app that the proposal does not list are reported in `restrictionsNotProposed`.
- **Unnamed fields:** object fields that a request names neither open nor fixed are written empty and reported per authorization in `fieldsLeftOpen`, so callers can warn about them. A field the object does not have is an error.
- **Verified after saving:** relay reads the app again after saving. SAP silently drops an unknown restriction ID, so if anything relay appended is missing, the call returns an error.
- **New result fields:** `authorizationsAdded`, `fieldsLeftOpen`, `authorizationsNotRequested`, `restrictionsAdded`, `restrictionsNotProposed`, and the steps `steps.authorizations` and `steps.restrictions`.
- **`readIamApp`** (`IamAppInfo`) now also returns `authorizations` (instances with their field value ranges) and `restrictions`.
- Types `IamAppAuthorization`, `IamAuthFieldsLeftOpen`, `IamAuthFieldRange`, `IamAuthFieldValues`, `IamAppAuthItem` and `IamAppRestriction` are exported from the package root.

### Where-used and deletes

**Why:** where-used dropped every hit whose ADT type relay had no config for. An object used only by such a type, for example a domain used only by a table type (`TTYP/DA`), looked unused, and `deleteObjects` would delete it.

- **Unconfigured referencers are kept.** Their `extension` is `adt:<ADT type>` (for example `adt:TTYP/DA`). Use the new **`isUnmappedExtension(extension)`** to recognize them; it never matches a configured extension. Callers that pass every `dependency.extension` to `getConfigByExtension` should check this first.
- **`Dependency.adtType`** carries the raw ADT type that SAP reported, on every hit.
- **Structures are recognized:** where-used reports structures as `TABL/DS`, which relay now maps to the structure config (`astablds`). Before this fix, structure referencers were dropped.
- **Packages and containers are excluded:** package nodes and container nodes that SAP marks as non-results are never reported. An unconfigured hit inside an object (for example inside a method) is reported once, as that object.
- **Deletes:** an unconfigured referencer now blocks the delete with `ExternalReferencesError`, unless its URI lies under a function group that is in the same delete set.

## Technical Details

- New `src/core/adt/iam/appAuthorizations.ts`: reads the authorization object detail (`sia6/auth/detail`) and the restriction-type proposal (`sia6/restrictionType/proposal`), appends authorizations and restriction types to the app document, and provides the matching and check helpers.
- `src/core/adt/iam/app.ts`: the save now runs in two locked passes, one for services, UI5 app ID, migration and authorizations, then one for the proposed restriction types. A re-read verifies the result.
- `src/core/adt/discovery/whereUsed.ts`: parses SAP's result tree (`parentUri`, `isResult`), adds `TYPE_ALIASES` (`TABL/DS` → `STRU/D`) and `isUnmappedExtension`.
- `src/core/adt/functionGroup/deleteRules.ts`: `owningGroupInSet` assigns an unconfigured hit to a function group in the set by its URI.
- Exports added to `core/adt/index.ts` and `src/index.ts`.
- Tests: new `iamAppAuth.test.ts` with six SIA6 fixtures; new cases in `whereUsed.test.ts` and `delete.test.ts`. These tests were not run for this changelog.
- Docs: `README.md` method table, an "IAM app authorizations" section in `docs/sap-adt.md`, and where-used fields in `docs/endpoints/search.md`.

## Commits Included

- 8109ecc - [UPDATE] Add IAM app authorizations to relay
- 2c15614 - [FIX] Where-used keeps referencers of unmapped types (adt:<type> extension, Dependency.adtType), maps TABL/DS to structures and excludes package and container nodes
