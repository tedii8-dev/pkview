import { useSyncExternalStore } from 'react';
import { getVisualRevision, subscribeVisuals } from '../lib/visualsStore';
export const useVisualRevision = () => useSyncExternalStore(subscribeVisuals, getVisualRevision, () => 0);
