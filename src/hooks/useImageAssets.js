import { createTaskQueue } from '../utils/taskQueue';
import { createBatchUpdates } from '../utils/batchUpdates';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { getPreviewMetadata, loadImageAsset, disposeImageAsset } from '../utils/imageAssets';

function imageAssetsReducer(state, action) {
    switch (action.type) {
        case 'upsertMany':
            return { ...state, ...Object.fromEntries(action.entries) };

        case 'prune': {
            const nextState = { ...state };
            for (const id of action.removedIds) delete nextState[id];
            return nextState;
        }

        default:
            return state;
    }
}

export function useImageAssets(images, { onError, onToast }) {
    const isMountedRef = useRef(true);
    const activeImageIdsRef = useRef(new Set());
    const hasShownAllImagesFailedRef = useRef(false);
    const notifiedFailedImageIdsRef = useRef(new Set());
    const imageAssetCacheRef = useRef(new Map());
    const imageLoadPromisesRef = useRef(new Map());
    const imageLoadControllersRef = useRef(new Map());

    const [imageAssets, dispatchImageAssets] = useReducer(imageAssetsReducer, {});
    const [enqueue] = useState(() => createTaskQueue(4));
    const [updates] = useState(() => createBatchUpdates((entries) => {
        dispatchImageAssets({ type: 'upsertMany', entries });
    }));

    useEffect(() => {
        isMountedRef.current = true;
        const imageLoadControllers = imageLoadControllersRef.current;
        const imageLoadPromises = imageLoadPromisesRef.current;
        const imageAssetCache = imageAssetCacheRef.current;

        return () => {
            isMountedRef.current = false;
            updates.clear();
            imageLoadControllers.forEach((controller) => controller.abort());
            imageLoadControllers.clear();
            imageLoadPromises.clear();
            imageAssetCache.forEach((asset) => disposeImageAsset(asset));
            imageAssetCache.clear();
        };
    }, [updates]);

    const ensureImageAsset = useCallback((image) => {
        const cachedAsset = imageAssetCacheRef.current.get(image.id);
        if (cachedAsset) {
            return Promise.resolve(cachedAsset);
        }

        const pendingAsset = imageLoadPromisesRef.current.get(image.id);
        if (pendingAsset) {
            return pendingAsset;
        }

        const controller = new AbortController();
        imageLoadControllersRef.current.set(image.id, controller);

        const loadPromise = enqueue(() => loadImageAsset(image, controller.signal), controller.signal)
        .catch(() => controller.signal.aborted ? null : ({ drawable: null, width: 100, height: 100, status: 'error' }))
        .then((asset) => {
            if (!asset) {
                return null;
            }

            if (controller.signal.aborted || !isMountedRef.current || !activeImageIdsRef.current.has(image.id)) {
                disposeImageAsset(asset);
                return null;
            }

            const previousAsset = imageAssetCacheRef.current.get(image.id);
            if (previousAsset && previousAsset !== asset) {
                disposeImageAsset(previousAsset);
            }
            imageAssetCacheRef.current.set(image.id, asset);

            if (isMountedRef.current) {
                updates.add(image.id, asset);
            }

            return asset;
        }).finally(() => {
            if (imageLoadControllersRef.current.get(image.id) === controller) {
                imageLoadPromisesRef.current.delete(image.id);
                imageLoadControllersRef.current.delete(image.id);
            }
        });

        imageLoadPromisesRef.current.set(image.id, loadPromise);
        return loadPromise;
    }, [enqueue, updates]);

    useEffect(() => {
        const nextActiveIds = new Set(images.map((image) => image.id));
        activeImageIdsRef.current = nextActiveIds;
        const removedIds = [];
        notifiedFailedImageIdsRef.current.forEach((id) => {
            if (!nextActiveIds.has(id)) {
                notifiedFailedImageIdsRef.current.delete(id);
            }
        });

        for (const [id, asset] of imageAssetCacheRef.current.entries()) {
            if (!nextActiveIds.has(id)) {
                removedIds.push(id);
                updates.remove(id);
                disposeImageAsset(asset);
                imageAssetCacheRef.current.delete(id);
            }
        }

        if (removedIds.length) {
            dispatchImageAssets({ type: 'prune', removedIds });
        }

        for (const [id, controller] of imageLoadControllersRef.current.entries()) {
            if (!nextActiveIds.has(id)) {
                controller.abort();
                imageLoadControllersRef.current.delete(id);
                imageLoadPromisesRef.current.delete(id);
            }
        }

        images.forEach((image) => {
            if (!imageAssetCacheRef.current.has(image.id)) {
                void ensureImageAsset(image);
            }
        });
    }, [images, ensureImageAsset, updates]);

    const { loadedImages, pendingImageCount, failedIds } = useMemo(
        () => getPreviewMetadata(images, imageAssets),
        [images, imageAssets]
    );
    const hasPendingImageMetadata = pendingImageCount > 0;
    const allImagesFailedToLoad = images.length > 0 && !hasPendingImageMetadata && failedIds.length === images.length;

    useEffect(() => {
        if (allImagesFailedToLoad) {
            if (!hasShownAllImagesFailedRef.current) {
                onError?.('画像を読み込めませんでした');
                hasShownAllImagesFailedRef.current = true;
            }
            return;
        }

        hasShownAllImagesFailedRef.current = false;
    }, [allImagesFailedToLoad, onError]);

    useEffect(() => {
        let newFailures = 0;
        for (const id of failedIds) {
            if (!notifiedFailedImageIdsRef.current.has(id)) {
                notifiedFailedImageIdsRef.current.add(id);
                newFailures++;
            }
        }

        if (newFailures && !allImagesFailedToLoad) {
            onToast?.(`${newFailures}件の画像を読み込めませんでした`, 'info');
        }
    }, [allImagesFailedToLoad, failedIds, onToast]);

    const getAsset = useCallback((id) => imageAssetCacheRef.current.get(id), []);
    const isActive = useCallback(() => isMountedRef.current, []);
    return { loadedImages, hasPendingImageMetadata, pendingImageCount, ensureImageAsset, getAsset, isActive };
}
