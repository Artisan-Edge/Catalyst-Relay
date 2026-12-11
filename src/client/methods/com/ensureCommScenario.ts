/**
 * Ensure a communication scenario (orchestration)
 *
 * Sequences: resolve every binding to add (all must be published) → create the scenario when it is
 * missing and creation was asked for → one locked save (OAuth 2.0 on, scopeDependent off after a
 * create, services added/removed) → publish locally when anything changed or the scenario is not
 * published. Bindings are checked before anything is written, so a bad binding leaves no
 * half-made scenario. Re-running is safe: listed services and settings in place are skipped, and
 * a published scenario without changes is not published again. Nothing is removed unless asked
 * for. With dryRun the scenario is read and the plan returned; nothing is written.
 */

import type { AsyncResult } from '../../../types/result';
import type { AdtRequestor, CommInboundService, CommInboundServiceCandidate, CommScenarioChanges, CommScenarioInfo, CommScenarioResult, EnsureCommScenarioOptions } from '../../../core/adt';
import type { ClientState } from '../../types';
import { ok, err } from '../../../types/result';
import * as adt from '../../../core/adt';
import { publishOptionsWithin } from '../iam/publishWithin';

export async function ensureCommScenario(state: ClientState, requestor: AdtRequestor, options: EnsureCommScenarioOptions): AsyncResult<CommScenarioResult> {
    if (!state.session) return err(new Error('Not logged in'));

    const startedAt = Date.now();
    const name = adt.comName(options.scenarioName);
    if (!name) return err(new Error('Communication scenario name is required'));
    const result: CommScenarioResult = {
        name,
        created: false,
        changed: false,
        descriptionDiffers: false,
        settingsChanged: [],
        servicesAdded: [],
        servicesRemoved: [],
        servicesAlreadyListed: [],
        servicesNotListed: [],
        published: false,
        publishStatus: '',
        scenario: null,
        steps: { create: 'SKIPPED', settings: 'SKIPPED', services: 'SKIPPED', publish: 'SKIPPED' },
    };
    const planned = options.dryRun ? 'PLANNED' : 'DONE';

    // Step 1: Read the scenario; a missing one is created only when asked to.
    const [existingXml, readErr] = await adt.readCommScenarioDocument(requestor, name);
    if (readErr) return err(readErr);
    let existing: CommScenarioInfo | null = null;
    if (existingXml !== null) {
        const [parsed, parseErr] = adt.parseCommScenario(existingXml, name);
        if (parseErr) return err(parseErr);
        existing = parsed;
    }
    if (!existing && !options.create) return err(new Error(`Communication scenario ${name} does not exist; create it first (catalyst adt comm-scenario create ${name} -p <package>)`));
    if (!existing && !options.packageName) return err(new Error(`Communication scenario ${name} does not exist; a package is required to create it`));
    if (existing && options.packageName && existing.packageName && adt.comName(existing.packageName) !== adt.comName(options.packageName)) {
        return err(new Error(`Communication scenario ${name} already exists in package ${existing.packageName}, not ${adt.comName(options.packageName)}; use that package or another name`));
    }
    if (existing && options.description) result.descriptionDiffers = existing.description !== adt.comDescription(options.description);

    // Step 2: Resolve every binding to add before writing anything; any that cannot be listed fails the run.
    const listedIds = new Set(existing?.inboundServices.map(service => service.ibsId) ?? []);
    const toAdd: CommInboundServiceCandidate[] = [];
    const problems: string[] = [];
    for (const binding of unique(options.addBindings ?? [])) {
        const listedRow = existing?.inboundServices.find(service => adt.comName(service.binding) === binding);
        const [resolved, resolveErr] = await adt.resolveBindingInboundService(requestor, binding, existing ? name : null);
        if (resolveErr) return err(resolveErr);
        if (resolved.service && listedIds.has(resolved.service.ibsId)) {
            result.servicesAlreadyListed.push(binding);
            continue;
        }
        if (resolved.service) {
            toAdd.push(resolved.service);
            continue;
        }
        // A listed row whose binding can no longer be resolved still counts as listed (nothing to add)
        if (listedRow) {
            result.servicesAlreadyListed.push(binding);
            continue;
        }
        problems.push(resolved.message);
    }
    if (problems.length > 0) return err(new Error(`Cannot add to communication scenario ${name}: ${problems.join('; ')}`));

    // Bindings to remove: by the row's binding text, else by the ID SAP gives the binding's service
    const toRemove: CommInboundService[] = [];
    for (const binding of unique(options.removeBindings ?? [])) {
        const rows = existing?.inboundServices.filter(service => adt.comName(service.binding) === binding || service.ibsId.startsWith(`${binding}_`)) ?? [];
        if (rows.length === 0) result.servicesNotListed.push(binding);
        toRemove.push(...rows);
    }

    const changes: CommScenarioChanges = {
        addServices: toAdd,
        removeServices: toRemove.map(service => service.ibsId),
    };
    if (options.oauth) changes.oauth = true;
    // A new scenario is meant to be scope independent: a $TMP probe came back scopeDependent, so the save makes sure
    if (!existing) changes.scopeIndependent = true;

    // Dry run: apply the plan to the current (or a to-be-created) document and report it
    if (options.dryRun) {
        const baseXml = existingXml ?? adt.buildScenarioDocument(name, options.packageName ?? '', options.description ?? name, options.oauth === true);
        const [plan, planErr] = adt.applyCommScenarioChanges(baseXml, name, changes);
        if (planErr) return err(planErr);
        if (!existing) result.steps.create = planned;
        recordSave(result, { saved: plan.body !== null, ...plan.result }, planned);
        if (!existing) result.changed = true;
        const [after, afterErr] = adt.parseCommScenario(plan.body ?? baseXml, name);
        if (afterErr) return err(afterErr);
        result.scenario = after;
        const wouldPublish = options.publish !== false && (result.changed || !existing?.published || options.forcePublish === true);
        if (wouldPublish) result.steps.publish = planned;
        return ok(result);
    }

    // Step 3: Create the scenario.
    if (!existing) {
        const [, createErr] = await adt.createCommScenarioObject(requestor, name, options.packageName ?? '', options.description ?? name, options.oauth === true, options.transport);
        if (createErr) return err(createErr);
        result.created = true;
        result.changed = true;
        result.steps.create = 'DONE';
    }

    // Step 4: Save settings and services (re-checked under the lock).
    const [saved, saveErr] = await adt.saveCommScenarioChanges(requestor, name, changes, options.transport);
    if (saveErr) return err(saveErr);
    recordSave(result, saved, 'DONE');

    // Step 5: Publish when anything changed or the scenario is not published; a failure is reported beside the result.
    const [current, currentErr] = await adt.readCommScenario(requestor, name);
    if (currentErr) return err(currentErr);
    result.scenario = current;
    const needsPublish = result.changed || !current?.published || options.forcePublish === true;
    if (options.publish === false || !needsPublish) {
        result.published = current?.published ?? false;
        result.publishStatus = current?.publishStatus ?? '';
        return ok(result);
    }

    const [status, publishErr] = await adt.publishCommScenario(requestor, name, publishOptionsWithin(startedAt, options.deadlineMs));
    if (publishErr) {
        result.publishError = publishErr;
        return ok(result);
    }
    result.publishStatus = status;
    result.published = true;
    result.steps.publish = 'DONE';
    const [after, afterErr] = await adt.readCommScenario(requestor, name);
    if (!afterErr && after) result.scenario = after;
    return ok(result);
}

function recordSave(result: CommScenarioResult, saved: { saved: boolean; settingsChanged: string[]; servicesAdded: CommInboundService[]; servicesRemoved: CommInboundService[] }, status: 'DONE' | 'PLANNED'): void {
    result.settingsChanged = saved.settingsChanged;
    result.servicesAdded = saved.servicesAdded;
    result.servicesRemoved = saved.servicesRemoved;
    if (saved.settingsChanged.length > 0) result.steps.settings = status;
    if (saved.servicesAdded.length > 0 || saved.servicesRemoved.length > 0) result.steps.services = status;
    result.changed ||= saved.saved;
}

function unique(names: string[]): string[] {
    return [...new Set(names.map(adt.comName).filter(Boolean))];
}
