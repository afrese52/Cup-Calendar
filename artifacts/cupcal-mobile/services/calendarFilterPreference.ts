import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  CalendarCategoryFilter,
  CalendarGameFeatureFilter,
} from '../data/events.ts';

const CALENDAR_FILTER_PREFERENCE_KEY = 'cupcal.calendar-event-filters.v1';
const categoryFilters: CalendarCategoryFilter[] = [
  'Alle Termine',
  'Turnier',
  'Liga',
  'Qualifikation',
  'Trainingsrunde',
];
const gameFeatureFilters: CalendarGameFeatureFilter[] = [
  'Alle Spielmerkmale',
  'Reload',
  'Zero Build',
];
const storage = (AsyncStorage as typeof AsyncStorage & { default?: typeof AsyncStorage }).default
  ?? AsyncStorage;

export type CalendarFilterPreference = {
  category: CalendarCategoryFilter;
  gameFeature: CalendarGameFeatureFilter;
};

function isCalendarCategoryFilter(value: unknown): value is CalendarCategoryFilter {
  return typeof value === 'string' && categoryFilters.includes(value as CalendarCategoryFilter);
}

function isCalendarGameFeatureFilter(value: unknown): value is CalendarGameFeatureFilter {
  return (
    typeof value === 'string' &&
    gameFeatureFilters.includes(value as CalendarGameFeatureFilter)
  );
}

export async function loadCalendarFilterPreference(
  storageApi: Pick<typeof storage, 'getItem'> = storage,
): Promise<CalendarFilterPreference | null> {
  const raw = await storageApi.getItem(CALENDAR_FILTER_PREFERENCE_KEY);
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('category' in parsed) ||
      !('gameFeature' in parsed) ||
      !isCalendarCategoryFilter(parsed.category) ||
      !isCalendarGameFeatureFilter(parsed.gameFeature)
    ) {
      return null;
    }

    return { category: parsed.category, gameFeature: parsed.gameFeature };
  } catch {
    return null;
  }
}

export async function saveCalendarFilterPreference(
  preference: CalendarFilterPreference,
  storageApi: Pick<typeof storage, 'setItem'> = storage,
): Promise<void> {
  await storageApi.setItem(CALENDAR_FILTER_PREFERENCE_KEY, JSON.stringify(preference));
}

export async function clearCalendarFilterPreference(
  storageApi: Pick<typeof storage, 'removeItem'> = storage,
): Promise<void> {
  await storageApi.removeItem(CALENDAR_FILTER_PREFERENCE_KEY);
}
