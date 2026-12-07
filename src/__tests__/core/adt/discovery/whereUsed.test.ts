/**
 * Unit Tests for findWhereUsed result parsing
 *
 * The regression: hits of a type with no config (table types, interfaces, …) and structures (reported
 * as TABL/DS, configured as STRU/D) were dropped, so an object used only by them looked unreferenced.
 * - Structures map to astablds; unconfigured types come back as `adt:<type>` with adtType set
 * - Package nodes (DEVC/K) and other non-result containers are never referencers
 * - An unconfigured sub-object hit is reported once, as its object
 */

import { describe, it, expect } from 'bun:test';
import { findWhereUsed, isUnmappedExtension } from '../../../../core/adt/discovery/whereUsed';
import { getConfigByExtension } from '../../../../core/adt';
import type { AdtRequestor } from '../../../../core/adt';

interface Node {
    name: string;
    type: string;
    uri: string;
    parentUri?: string;
    isResult?: boolean;
    pkg?: string;
}

const PKG_URI = '/sap/bc/adt/packages/zpkg';
const PACKAGE: Node = { name: 'ZPKG', type: 'DEVC/K', uri: PKG_URI, isResult: false };

function usages(nodes: Node[]): string {
    const items = nodes.map(n => {
        const parent = n.parentUri ? ` parentUri="${n.parentUri}"` : '';
        const result = n.isResult === undefined ? '' : ` isResult="${n.isResult}"`;
        return `<usageReferences:referencedObject uri="${n.uri}"${parent}${result} canHaveChildren="false"><usageReferences:adtObject adtcore:name="${n.name}" adtcore:type="${n.type}"><adtcore:packageRef adtcore:name="${n.pkg ?? 'ZPKG'}"/></usageReferences:adtObject></usageReferences:referencedObject>`;
    }).join('');
    return `<?xml version="1.0" encoding="utf-8"?><usageReferences:usageReferenceResult xmlns:usageReferences="http://www.sap.com/adt/ris/usageReferences" xmlns:adtcore="http://www.sap.com/adt/core"><usageReferences:referencedObjects>${items}</usageReferences:referencedObjects></usageReferences:usageReferenceResult>`;
}

function answering(nodes: Node[]): AdtRequestor {
    return { request: async () => [new Response(usages(nodes), { status: 200 }), null] };
}

const DOMAIN = { name: 'ZDOM', extension: 'asdoma' };

describe('findWhereUsed', () => {
    it('maps a structure hit (TABL/DS) to astablds', async () => {
        const [deps, error] = await findWhereUsed(answering([
            PACKAGE,
            { name: 'ZSTRUCT', type: 'TABL/DS', uri: '/sap/bc/adt/ddic/structures/zstruct', parentUri: PKG_URI, isResult: true },
        ]), DOMAIN);

        expect(error).toBeNull();
        expect(deps).toEqual([{ name: 'ZSTRUCT', extension: 'astablds', package: 'ZPKG', usageType: 'reference', uri: '/sap/bc/adt/ddic/structures/zstruct', adtType: 'TABL/DS' }]);
    });

    it('still maps STRU/D to astablds', async () => {
        const [deps] = await findWhereUsed(answering([{ name: 'ZSTRUCT', type: 'STRU/D', uri: '/sap/bc/adt/ddic/structures/zstruct', isResult: true }]), DOMAIN);

        expect(deps!.map(d => d.extension)).toEqual(['astablds']);
    });

    it('keeps a table type hit as adt:TTYP/DA', async () => {
        const [deps, error] = await findWhereUsed(answering([
            PACKAGE,
            { name: 'ZTT', type: 'TTYP/DA', uri: '/sap/bc/adt/ddic/tabletypes/ztt', parentUri: PKG_URI, isResult: true },
        ]), DOMAIN);

        expect(error).toBeNull();
        expect(deps).toEqual([{ name: 'ZTT', extension: 'adt:TTYP/DA', package: 'ZPKG', usageType: 'reference', uri: '/sap/bc/adt/ddic/tabletypes/ztt', adtType: 'TTYP/DA' }]);
        expect(isUnmappedExtension(deps![0]!.extension)).toBe(true);
        expect(getConfigByExtension(deps![0]!.extension)).toBeNull();
    });

    it('never reports a package node, with or without isResult', async () => {
        const [deps] = await findWhereUsed(answering([
            PACKAGE,
            { name: 'ZOTHER', type: 'DEVC/K', uri: '/sap/bc/adt/packages/zother' },
            { name: 'ZSUB', type: 'DEVC/K', uri: '/sap/bc/adt/packages/zsub', parentUri: PKG_URI, isResult: true },
        ]), DOMAIN);

        expect(deps).toEqual([]);
    });

    it('skips an unconfigured non-result container', async () => {
        const [deps] = await findWhereUsed(answering([{ name: 'ZGROUPING', type: 'XXXX/X', uri: '/x', isResult: false }]), DOMAIN);

        expect(deps).toEqual([]);
    });

    it('reports an unconfigured sub-object hit through its configured object only', async () => {
        const classUri = '/sap/bc/adt/oo/classes/zcl_a';
        const [deps] = await findWhereUsed(answering([
            PACKAGE,
            { name: 'ZCL_A', type: 'CLAS/OC', uri: classUri, parentUri: PKG_URI, isResult: false },
            { name: 'DO_IT', type: 'CLAS/OM', uri: `${classUri}/source/main#type=CLAS/OM;name=DO_IT`, parentUri: classUri, isResult: true },
        ]), DOMAIN);

        expect(deps!.map(d => `${d.name}.${d.extension}`)).toEqual(['ZCL_A.aclass']);
    });

    it('reports unconfigured sub-object hits once, as their unconfigured object', async () => {
        const intfUri = '/sap/bc/adt/oo/interfaces/zif_a';
        const [deps] = await findWhereUsed(answering([
            PACKAGE,
            { name: 'ZIF_A', type: 'INTF/OI', uri: intfUri, parentUri: PKG_URI, isResult: false },
            { name: 'M1', type: 'INTF/IO', uri: `${intfUri}#m1`, parentUri: intfUri, isResult: true },
            { name: 'M2', type: 'INTF/IO', uri: `${intfUri}#m2`, parentUri: intfUri, isResult: true },
        ]), DOMAIN);

        expect(deps!.map(d => `${d.name}.${d.extension}`)).toEqual(['ZIF_A.adt:INTF/OI']);
        expect(deps![0]!.uri).toBe(intfUri);
    });
});

describe('isUnmappedExtension', () => {
    it('is false for every configured extension', () => {
        expect(isUnmappedExtension('astablds')).toBe(false);
        expect(isUnmappedExtension('adt:TTYP/DA')).toBe(true);
    });
});
