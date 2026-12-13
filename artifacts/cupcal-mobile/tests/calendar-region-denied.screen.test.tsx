import React from 'react';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Platform } from 'react-native';
import CalendarScreen from '../app/(tabs)/index';

const mockContext: { current: Record<string, any> } = { current: {} };

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn() }));
jest.mock('../services/calendarRegionPreference', () => ({
  hasSeenLocationDisclosure: jest.fn(async () => true),
  loadCalendarRegionPreference: jest.fn(async () => null),
  saveLocationDisclosureShown: jest.fn(async () => undefined),
  saveCalendarRegionPreference: jest.fn(async () => undefined),
}));
jest.mock('../services/deviceRegion', () => ({
  resolveDeviceRegion: jest.fn(async () => ({
    status: 'permission-required',
    permission: {
      granted: false,
      status: 'denied',
      canAskAgain: true,
      expires: 'never',
    },
  })),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({}),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View: MockView } = require('react-native');
  return { SafeAreaView: MockView };
});
jest.mock('@/hooks/useColors', () => ({
  useColors: () => ({
    background: '#fff',
    foreground: '#111',
    mutedForeground: '#666',
    primary: '#06c',
    primaryForeground: '#fff',
    secondary: '#eee',
    secondaryForeground: '#333',
    destructive: '#c00',
    success: '#080',
    warning: '#a60',
    accent: '#def',
    accentForeground: '#123',
    heroHighlight: '#def',
    heroMeta: '#ddd',
    heroForeground: '#fff',
    card: '#fff',
    border: '#ddd',
    surfaceRaised: '#f5f5f5',
    categoryTournament: '#9c0',
    categoryLeague: '#09c',
    categoryQualification: '#c90',
    categoryTraining: '#90c',
  }),
}));
jest.mock('@/state/AppContext', () => ({
  useCupCal: () => {
    const React = require('react');
    const [calendarCategoryFilter, setCalendarCategoryFilter] = React.useState(
      mockContext.current.calendarCategoryFilter ?? 'Alle Termine',
    );
    const [calendarGameFeatureFilter, setCalendarGameFeatureFilter] = React.useState(
      mockContext.current.calendarGameFeatureFilter ?? 'Alle Spielmerkmale',
    );
    return {
      ...mockContext.current,
      calendarCategoryFilter,
      calendarGameFeatureFilter,
      setCalendarCategoryFilter,
      setCalendarGameFeatureFilter,
      resetCalendarFilters: () => {
        setCalendarCategoryFilter('Alle Termine');
        setCalendarGameFeatureFilter('Alle Spielmerkmale');
      },
    };
  },
}));
jest.mock('@/components/MonthCalendar', () => {
  const React = require('react');
  const ReactNative = require('react-native');
  return {
    MonthCalendar: () => React.createElement(ReactNative.View, { testID: 'month-calendar' }),
  };
});

const mockPreference = jest.requireMock('../services/calendarRegionPreference') as {
  hasSeenLocationDisclosure: jest.Mock;
  loadCalendarRegionPreference: jest.Mock;
  saveLocationDisclosureShown: jest.Mock;
  saveCalendarRegionPreference: jest.Mock;
};
const mockDeviceRegion = jest.requireMock('../services/deviceRegion') as {
  resolveDeviceRegion: jest.Mock;
};
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');

function setPlatformOS(platform: 'android' | 'ios') {
  Object.defineProperty(Platform, 'OS', {
    configurable: true,
    value: platform,
  });
}

async function renderCalendarScreen() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  });
  return await render(
    <QueryClientProvider client={queryClient}>
      <CalendarScreen />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockContext.current = {
    events: [],
    bookmarkedIds: [],
    toggleBookmark: jest.fn(async () => undefined),
    calendarCategoryFilter: 'Alle Termine',
    calendarGameFeatureFilter: 'Alle Spielmerkmale',
    eventError: null,
    calendarStorageError: null,
    bookmarkStorageError: null,
  };
  mockPreference.hasSeenLocationDisclosure.mockReset().mockResolvedValue(true as never);
  mockPreference.loadCalendarRegionPreference.mockReset().mockResolvedValue(null as never);
  mockPreference.saveLocationDisclosureShown.mockReset().mockResolvedValue(undefined as never);
  mockPreference.saveCalendarRegionPreference.mockReset().mockResolvedValue(undefined as never);
  mockDeviceRegion.resolveDeviceRegion.mockReset().mockResolvedValue({
    status: 'permission-required',
    permission: {
      granted: false,
      status: 'denied',
      canAskAgain: true,
      expires: 'never',
    },
  } as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  if (originalPlatformDescriptor) {
    Object.defineProperty(Platform, 'OS', originalPlatformDescriptor);
  }
});

test.each(['ios', 'android'] as const)(
  'lässt nach abgelehnter Standortfreigabe die manuelle Regionswahl auf %s erreichbar',
  async (platform) => {
    setPlatformOS(platform);
    const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    let savedPreference: { region: string; source: 'automatic' | 'manual' } | null = null;
    mockPreference.saveCalendarRegionPreference.mockImplementation(async (preference) => {
      savedPreference = preference as { region: string; source: 'automatic' | 'manual' };
    });

    const firstOpen = await renderCalendarScreen();
    await fireEvent.press(firstOpen.getByTestId('calendar-filter'));
    const deniedMessage =
      'Standortfreigabe wurde abgelehnt. Tippe auf „Automatisch“, um erneut zu fragen, oder wähle die Region manuell.';
    await waitFor(() =>
      expect(firstOpen.getByText(deniedMessage)).toBeTruthy(),
    );
    const status = firstOpen.getByTestId('calendar-region-status');
    const deniedMessageNode = firstOpen.getByTestId('calendar-region-message');
    expect(status.props.accessibilityRole).toBe('text');
    expect(status.props.accessibilityLabel).toBe('Manuell ausgewählt · Alle Regionen');
    expect(deniedMessageNode.props.accessibilityLabel).toBe(deniedMessage);
    if (platform === 'ios') {
      expect(announceSpy).toHaveBeenCalledWith(deniedMessage);
    } else {
      expect(deniedMessageNode.props.accessibilityLiveRegion).toBe('polite');
    }
    expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledWith('initial');

    await fireEvent.press(firstOpen.getByTestId('calendar-filter-region-NAE'));
    await waitFor(() =>
      expect(savedPreference).toEqual({ region: 'NAE', source: 'manual' }),
    );
    expect(firstOpen.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
      .toBe(true);
    expect(firstOpen.getByTestId('calendar-filter-region-NAE').props.accessibilityLabel)
      .toBe('Region: NAE');
    expect(status.props.accessibilityLabel).toBe('Manuell ausgewählt · NAE');
    await waitFor(() => expect(announceSpy).toHaveBeenCalledWith(
      'Filterstatus aktualisiert. Terminart: Alle Termine; Spielmerkmal: Alle Spielmerkmale; Region: NAE. Keine passenden Termine.',
    ));
    expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(1);
    firstOpen.unmount();
  },
);

test.each(['ios', 'android'] as const)(
  'erklärt auf %s eine nur vorübergehend gespeicherte manuelle Regionswahl',
  async (platform) => {
    setPlatformOS(platform);
    const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    let persistedPreference: { region: string; source: 'automatic' | 'manual' } | null = null;
    mockPreference.loadCalendarRegionPreference.mockImplementation(async () => persistedPreference);
    mockPreference.saveCalendarRegionPreference.mockImplementation(async () => {
      throw new Error('Local storage unavailable');
    });

    const firstOpen = await renderCalendarScreen();
    await fireEvent.press(firstOpen.getByTestId('calendar-filter'));
    await waitFor(() =>
      expect(firstOpen.getByText(/Standortfreigabe wurde abgelehnt/)).toBeTruthy(),
    );
    await fireEvent.press(firstOpen.getByTestId('calendar-filter-region-NAE'));

    const saveFailureMessage =
      'Die Auswahl „NAE“ gilt nur für diese Sitzung. Sie konnte nicht gespeichert werden und wird nach einem App-Neustart nicht wiederhergestellt.';
    const preferenceMessage = await firstOpen.findByTestId('calendar-region-preference-message');
    await waitFor(() => {
      expect(preferenceMessage.props.children).toBe(saveFailureMessage);
      expect(preferenceMessage.props.accessibilityLabel).toBe(saveFailureMessage);
    });
    if (platform === 'ios') {
      expect(announceSpy).toHaveBeenCalledWith(saveFailureMessage);
    } else {
      expect(preferenceMessage.props.accessibilityLiveRegion).toBe('polite');
    }
    expect(firstOpen.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
      .toBe(true);
    expect(firstOpen.getByTestId('calendar-region-status').props.accessibilityLabel)
      .toBe('Manuell ausgewählt · NAE');
    expect(persistedPreference).toBeNull();
    firstOpen.unmount();
  },
);

test.each(['ios', 'android'] as const)(
  'zeigt nach einem Neustart ohne gespeicherte Regionswahl auf %s die Standardregion',
  async (platform) => {
    setPlatformOS(platform);
    mockPreference.loadCalendarRegionPreference.mockResolvedValue(null as never);

    const view = await renderCalendarScreen();
    await waitFor(() =>
      expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledWith('initial'),
    );
    await fireEvent.press(view.getByTestId('calendar-filter'));

    expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
      .toBe(false);
    expect(view.getByTestId('calendar-region-status').props.accessibilityLabel)
      .toBe('Manuell ausgewählt · Alle Regionen');
    expect(view.queryByTestId('calendar-region-preference-message')).toBeNull();
    view.unmount();
  },
);

test.each(['ios', 'android'] as const)(
  'zeigt nach einem Anbieterfehler auf %s eine neutrale Meldung und erlaubt die manuelle Regionswahl',
  async (platform) => {
    setPlatformOS(platform);
    const coordinates = { latitude: '37.4219983', longitude: '-122.0840001' };
    const providerError = new Error(
      `Standortanbieterfehler bei ${coordinates.latitude}, ${coordinates.longitude}`,
    );
    let savedPreference: { region: string; source: 'automatic' | 'manual' } | null = null;
    mockDeviceRegion.resolveDeviceRegion.mockImplementationOnce(async () => {
      throw providerError;
    });
    mockPreference.saveCalendarRegionPreference.mockImplementation(async (preference) => {
      savedPreference = preference as { region: string; source: 'automatic' | 'manual' };
    });

    const view = await renderCalendarScreen();
    await fireEvent.press(view.getByTestId('calendar-filter'));
    const neutralMessage = await view.findByText(
      'Standort konnte nicht ermittelt werden. Du kannst die Region manuell wählen.',
    );
    const renderedContent = JSON.stringify(view.toJSON());

    expect(neutralMessage).toBeTruthy();
    expect(renderedContent).not.toContain(providerError.message);
    expect(renderedContent).not.toContain(coordinates.latitude);
    expect(renderedContent).not.toContain(coordinates.longitude);
    expect(view.getByTestId('calendar-filter-region-NAE')).toBeTruthy();

    await fireEvent.press(view.getByTestId('calendar-filter-region-NAE'));
    await waitFor(() =>
      expect(savedPreference).toEqual({ region: 'NAE', source: 'manual' }),
    );
    expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
      .toBe(true);
    expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(1);
    view.unmount();
  },
);

test(
  'behält nach einem Android-Anbieterfehler die letzte automatische Region als nicht aktuell bestätigt',
  async () => {
    setPlatformOS('android');
    mockPreference.loadCalendarRegionPreference.mockResolvedValue({
      region: 'EU',
      source: 'automatic',
    } as never);
    mockDeviceRegion.resolveDeviceRegion.mockImplementationOnce(async () => {
      throw new Error('Standortanbieter vorübergehend nicht verfügbar');
    });

    const view = await renderCalendarScreen();
    await waitFor(() =>
      expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledWith('initial'),
    );
    await fireEvent.press(view.getByTestId('calendar-filter'));

    const status = view.getByTestId('calendar-region-status');
    await waitFor(() =>
      expect(status.props.accessibilityLabel)
        .toBe('Zuletzt bestätigt · EU (nicht aktuell)'),
    );
    expect(view.getByText(
      'Standort konnte nicht ermittelt werden. Du kannst die Region manuell wählen.',
    )).toBeTruthy();
    expect(view.getByTestId('calendar-filter-region-EU').props.accessibilityState.selected)
      .toBe(true);
    expect(view.getByTestId('calendar-filter-region-NAE')).toBeTruthy();
    expect(mockPreference.saveCalendarRegionPreference).not.toHaveBeenCalled();
    view.unmount();
  },
);

test(
  'ermöglicht nach einem Anbieterfehler auf Android einen erfolgreichen automatischen Neuversuch',
  async () => {
    setPlatformOS('android');
    const providerError = new Error('Standortanbieterfehler bei 37.4219983, -122.0840001');
    const savedPreferences: Array<{ region: string; source: 'automatic' | 'manual' }> = [];
    mockDeviceRegion.resolveDeviceRegion
      .mockImplementationOnce(async () => {
        throw providerError;
      })
      .mockResolvedValueOnce({
        status: 'ready',
        region: 'EU',
        permission: {
          granted: true,
          status: 'granted',
          canAskAgain: true,
          expires: 'never',
        },
      } as never);
    mockPreference.saveCalendarRegionPreference.mockImplementation(async (preference) => {
      savedPreferences.push(
        preference as { region: string; source: 'automatic' | 'manual' },
      );
    });

    const view = await renderCalendarScreen();
    await waitFor(() =>
      expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(1),
    );
    await fireEvent.press(view.getByTestId('calendar-filter'));

    const neutralMessage =
      'Standort konnte nicht ermittelt werden. Du kannst die Region manuell wählen.';
    await waitFor(() =>
      expect(view.getByTestId('calendar-region-message').props.children).toBe(neutralMessage),
    );
    expect(JSON.stringify(view.toJSON())).not.toContain(providerError.message);

    await fireEvent.press(view.getByTestId('calendar-region-detect'));
    await waitFor(() =>
      expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(2),
    );
    expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenLastCalledWith('explicit');
    await waitFor(() =>
      expect(view.queryByTestId('calendar-region-message')).toBeNull(),
    );
    await waitFor(() =>
      expect(savedPreferences).toContainEqual({ region: 'EU', source: 'automatic' }),
    );
    expect(view.getByText('Automatisch ermittelt · EU')).toBeTruthy();
    expect(view.getByTestId('calendar-filter-region-EU').props.accessibilityState.selected)
      .toBe(true);

    const manualRegion = view.getByTestId('calendar-filter-region-NAE');
    expect(manualRegion).toBeTruthy();
    await fireEvent.press(manualRegion);
    await waitFor(() =>
      expect(savedPreferences).toContainEqual({ region: 'NAE', source: 'manual' }),
    );
    expect(view.getByTestId('calendar-region-status').props.accessibilityLabel)
      .toBe('Manuell ausgewählt · NAE');
    expect(view.queryByTestId('calendar-region-message')).toBeNull();
    view.unmount();
  },
);
