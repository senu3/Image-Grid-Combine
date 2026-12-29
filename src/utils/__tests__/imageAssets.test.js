import test from 'node:test';
import assert from 'node:assert/strict';
import { getPreviewMetadata } from '../imageAssets.js';

const images = [{ id: 'b', name: 'second' }, { id: 'a' }];
const failed = { status: 'error', width: 100, height: 100 };

test('pending preview reports failures without building partial layout data', () => {
    assert.deepEqual(getPreviewMetadata(images, { a: failed, removed: failed }), {
        pendingImageCount: 1, failedIds: ['a'], loadedImages: [],
    });
});

test('complete preview preserves order and fallback dimensions without copying drawables', () => {
    const assets = { a: failed, b: { width: 40, height: 60, drawable: {} } };
    assert.deepEqual(getPreviewMetadata(images, assets), {
        pendingImageCount: 0, failedIds: ['a'],
        loadedImages: [
            { ...images[0], width: 40, height: 60 },
            { ...images[1], width: 100, height: 100 },
        ],
    });
});
