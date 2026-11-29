import type { LocationPermissionResponse } from 'expo-location';
import { getNearestTournamentRegion } from '../data/regionFromLocation.ts';
import type { TournamentRegion } from '../data/events';

export type DeviceRegionStatus =
  | 'ready'
  | 'permission-required'
  | 'settings-required'
  | 'services-disabled';

export type DeviceRegionResult = {
  status: DeviceRegionStatus;
  permission: LocationPermissionResponse;
  region?: Exclude<TournamentRegion, 'GLOBAL'>;
};

export type RegionPermissionRequest = 'initial' | 'explicit';

type LocationApi = typeof import('expo-location');

export async function resolveDeviceRegion(
  request: RegionPermissionRequest,
  locationApi?: LocationApi,
): Promise<DeviceRegionResult> {
  const location = locationApi ?? (await import('expo-location'));
  const permission = await location.getForegroundPermissionsAsync();

  // Detect disabled device-wide location services before requesting permission.
  // This keeps the manual region picker available without prompting users for a
  // permission that cannot be used until they re-enable the system service.
  if (!(await location.hasServicesEnabledAsync())) {
    return { status: 'services-disabled', permission };
  }

  const shouldAsk =
    !permission.granted &&
    permission.canAskAgain &&
    (request === 'explicit' || permission.status === 'undetermined');
  let resolvedPermission = permission;
  if (shouldAsk) {
    resolvedPermission = await location.requestForegroundPermissionsAsync();
  }

  if (!resolvedPermission.granted) {
    return {
      status: resolvedPermission.canAskAgain ? 'permission-required' : 'settings-required',
      permission: resolvedPermission,
    };
  }

  // Recheck after a permission prompt in case the user disabled location
  // services while the native dialog was open.
  if (!(await location.hasServicesEnabledAsync())) {
    return { status: 'services-disabled', permission: resolvedPermission };
  }

  let position: Awaited<ReturnType<LocationApi['getCurrentPositionAsync']>>;
  try {
    position = await location.getCurrentPositionAsync({
      accuracy: location.Accuracy.Low,
    });
  } catch {
    // Provider errors may contain sensitive location details. Do not propagate
    // their message, stack, or cause to callers that might report the error.
    throw new Error('Standort konnte nicht ermittelt werden.');
  }
  const region = getNearestTournamentRegion(
    position.coords.latitude,
    position.coords.longitude,
  );

  return region
    ? { status: 'ready', permission: resolvedPermission, region }
    : { status: 'services-disabled', permission: resolvedPermission };
}
