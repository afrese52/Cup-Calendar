import React from 'react';
import { expect, jest, test } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { ErrorFallback } from '../components/ErrorFallback';

jest.mock('react-native', () => {
  const React = require('react');
  const ReactNative =
    jest.requireActual<typeof import('react-native')>('react-native');
  const mockedReactNative = Object.create(Object.getPrototypeOf(ReactNative));
  Object.defineProperties(
    mockedReactNative,
    Object.getOwnPropertyDescriptors(ReactNative),
  );
  Object.defineProperty(mockedReactNative, 'Modal', {
    configurable: true,
    value: ({
      visible,
      children,
    }: {
      visible: boolean;
      children: unknown;
    }) =>
      visible
        ? React.createElement(ReactNative.View, null, children)
        : null,
  });
  return mockedReactNative;
});
jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo', () => ({ reloadAppAsync: jest.fn(async () => undefined) }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock('@/hooks/useColors', () => ({
  useColors: () => ({
    background: '#fff',
    foreground: '#111',
    mutedForeground: '#666',
    primary: '#06c',
    primaryForeground: '#fff',
    card: '#fff',
    border: '#ddd',
  }),
}));

test('redacts GPS coordinates from visible development error details', async () => {
  const error = new Error(
    'GPS lookup failed at 37.4219983, -122.0840001 (lat: 37.4219983, lon: -122.0840001)',
  );
  error.stack =
    'Error: GPS_FIX at 37.4219983, -122.0840001\n    at locate (lat=37.4219983, longitude=-122.0840001)';

  const view = await render(<ErrorFallback error={error} resetError={jest.fn()} />);
  await fireEvent.press(view.getByLabelText('View error details'));

  const visibleDetails = view
    .getAllByText(/Error:|Stack Trace:|GPS lookup failed|GPS_FIX/)
    .map((element) => String(element.props.children))
    .join('\n');

  expect(visibleDetails).toContain('GPS lookup failed');
  expect(visibleDetails).toContain('Stack Trace:');
  expect(visibleDetails).not.toContain('37.4219983');
  expect(visibleDetails).not.toContain('-122.0840001');
});

test('keeps GPS coordinates redacted when ErrorBoundary catches a render error', async () => {
  const latitude = '64.1234567';
  const longitude = '-21.9876543';
  const renderError = new Error(
    `GPS lookup failed at ${latitude}, ${longitude}`,
  );

  function ThrowingChild(): React.ReactElement {
    throw renderError;
  }

  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation(() => undefined);

  try {
    const view = await render(
      <ErrorBoundary>
        <ThrowingChild />
      </ErrorBoundary>,
    );

    expect(view.getByText('Something went wrong')).toBeTruthy();
    await fireEvent.press(view.getByLabelText('View error details'));

    const visibleDetails = String(
      view.getByText(/Error:/).props.children,
    );
    expect(visibleDetails).toContain('GPS lookup failed');
    expect(visibleDetails).not.toContain(latitude);
    expect(visibleDetails).not.toContain(longitude);
  } finally {
    consoleError.mockRestore();
  }
});
