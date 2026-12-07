/**
 * Where-Used — Find object dependencies
 */

import type { Result, AsyncResult } from '../../../types/result';
import { ok, err } from '../../../types/result';
import type { ObjectRef } from '../../../types/requests';
import type { AdtRequestor } from '../types';

/**
 * Where-used dependency
 */
export interface Dependency {
    name: string;
    /** Configured extension, or `adt:<ADT type>` for a type relay has no config for (see isUnmappedExtension) */
    extension: string;
    package: string;
    usageType: string;
    /** ADT URI of the using object (e.g. …/functions/groups/zfoo/includes/lzfoot00) */
    uri?: string;
    /** Raw ADT type SAP reported (e.g. 'TTYP/DA') */
    adtType?: string;
}

import { getConfigByType, getConfigByExtension } from '../types';
import { objectUri } from '../helpers';
import { extractError, safeParseXml } from '../../utils/xml';

const USAGE_NS = 'http://www.sap.com/adt/ris/usageReferences';
const ADTCORE_NS = 'http://www.sap.com/adt/core';
const PACKAGE_TYPE = 'DEVC/K';
const UNMAPPED_EXTENSION_PREFIX = 'adt:';
// Types where-used reports differently from the config's own type
const TYPE_ALIASES: Record<string, string> = { 'TABL/DS': 'STRU/D' };

/**
 * True for the extension of a where-used hit whose ADT type relay has no config for
 * (`adt:<ADT type>`, e.g. `adt:TTYP/DA`). It never matches a configured extension.
 */
export function isUnmappedExtension(extension: string): boolean {
    return extension.startsWith(UNMAPPED_EXTENSION_PREFIX);
}

/**
 * Find where an object is used (dependencies)
 *
 * @param client - ADT client
 * @param object - Object to analyze
 * @returns Array of dependent objects or error
 */
export async function findWhereUsed(
    client: AdtRequestor,
    object: ObjectRef
): AsyncResult<Dependency[], Error> {
    // Validate object extension is supported.
    const config = getConfigByExtension(object.extension);
    if (!config) {
        return err(new Error(`Unsupported extension: ${object.extension}`));
    }

    // Build object URI and request body.
    const [uri, uriErr] = objectUri(config, object);
    if (uriErr) return err(uriErr);
    const body = `<?xml version="1.0" encoding="UTF-8"?>
    <usagereferences:usageReferenceRequest xmlns:usagereferences="http://www.sap.com/adt/ris/usageReferences">
      <usagereferences:affectedObjects/>
    </usagereferences:usageReferenceRequest>`;

    // Execute where-used query.
    const [response, requestErr] = await client.request({
        method: 'POST',
        path: '/sap/bc/adt/repository/informationsystem/usageReferences',
        params: {
            'uri': uri,
            'ris_request_type': 'usageReferences',
        },
        headers: {
            'Content-Type': 'application/vnd.sap.adt.repository.usagereferences.request.v1+xml',
            'Accept': 'application/vnd.sap.adt.repository.usagereferences.result.v1+xml',
        },
        body,
    });

    // Validate successful response.
    if (requestErr) { return err(requestErr); }
    if (!response.ok) {
        const text = await response.text();
        const errorMsg = extractError(text);
        return err(new Error(`Where-used query failed: ${errorMsg}`));
    }

    // Parse dependencies from response.
    const text = await response.text();
    const [dependencies, parseErr] = parseWhereUsed(text);
    if (parseErr) { return err(parseErr); }
    return ok(dependencies);
}

// One referencedObject node of the result tree
interface UsageNode {
    name: string;
    type: string;
    packageName: string;
    uri: string;
    parentUri: string;
    // false only for an explicit isResult="false" (a container: package, or the object holding a sub-object hit)
    isResult: boolean;
    extension: string | null;
}

// Parse where-used results from XML.
//
// The result is a tree (package → object → sub-object, linked by parentUri). Hits of a configured type
// are kept as before, at any level. An unconfigured hit is reported as its object: the topmost
// non-package node above it, unless a configured node already stands for it. Packages never count.
function parseWhereUsed(xml: string): Result<Dependency[], Error> {
    const [doc, parseErr] = safeParseXml(xml);
    if (parseErr) { return err(parseErr); }

    const nodes = readNodes(doc);
    const byUri = new Map<string, UsageNode>();
    for (const node of nodes) {
        if (node.uri && !byUri.has(node.uri)) byUri.set(node.uri, node);
    }

    const dependencies: Dependency[] = [];
    const emitted = new Set<UsageNode>();
    const emit = (node: UsageNode, extension: string) => {
        if (emitted.has(node)) return;
        emitted.add(node);
        dependencies.push(toDependency(node, extension));
    };

    for (const node of nodes) {
        if (node.type === PACKAGE_TYPE) continue;
        if (node.extension) {
            emit(node, node.extension);
            continue;
        }
        if (!node.isResult) continue;

        const chain = objectChain(node, byUri);
        if (chain.some(n => n.extension)) continue;
        const owner = chain[chain.length - 1] ?? node;
        emit(owner, `${UNMAPPED_EXTENSION_PREFIX}${owner.type}`);
    }

    return ok(dependencies);
}

function readNodes(doc: Document): UsageNode[] {
    const nodes: UsageNode[] = [];
    const referencedObjects = doc.getElementsByTagNameNS(USAGE_NS, 'referencedObject');
    for (let i = 0; i < referencedObjects.length; i++) {
        const refObj = referencedObjects[i];
        if (!refObj) continue;

        const adtObject = refObj.getElementsByTagNameNS(USAGE_NS, 'adtObject')[0];
        if (!adtObject) continue;

        const name = adtObject.getAttributeNS(ADTCORE_NS, 'name') || adtObject.getAttribute('adtcore:name');
        const type = adtObject.getAttributeNS(ADTCORE_NS, 'type') || adtObject.getAttribute('adtcore:type');
        if (!name || !type) continue;

        const packageRef = adtObject.getElementsByTagNameNS(ADTCORE_NS, 'packageRef')[0];
        const packageName = packageRef
            ? (packageRef.getAttributeNS(ADTCORE_NS, 'name') || packageRef.getAttribute('adtcore:name'))
            : '';

        nodes.push({
            name,
            type,
            packageName: packageName || '',
            uri: refObj.getAttribute('uri') || '',
            parentUri: refObj.getAttribute('parentUri') || '',
            isResult: refObj.getAttribute('isResult') !== 'false',
            extension: getConfigByType(TYPE_ALIASES[type] ?? type)?.extension ?? null,
        });
    }
    return nodes;
}

// The node and its non-package ancestors, nearest first
function objectChain(node: UsageNode, byUri: ReadonlyMap<string, UsageNode>): UsageNode[] {
    const chain = [node];
    const seen = new Set<UsageNode>([node]);
    let parent = byUri.get(node.parentUri);
    while (parent && parent.type !== PACKAGE_TYPE && !seen.has(parent)) {
        chain.push(parent);
        seen.add(parent);
        parent = byUri.get(parent.parentUri);
    }
    return chain;
}

function toDependency(node: UsageNode, extension: string): Dependency {
    const dependency: Dependency = {
        name: node.name,
        extension,
        package: node.packageName,
        usageType: 'reference',
        adtType: node.type,
    };
    if (node.uri) dependency.uri = node.uri;
    return dependency;
}
