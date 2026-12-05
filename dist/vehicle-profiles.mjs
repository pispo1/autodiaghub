export const vehicleSelectionKey = 'autodiaghub:psa-selection:v1';
const profilePrefix = 'autodiaghub:vehicle-profile:v1:';
const dashboardPrefix = 'autodiaghub:psa-dashboard:v1:';

export function readVehicleSelection(storage) {
  try {
    return JSON.parse(storage.getItem(vehicleSelectionKey)) || {};
  } catch {
    return {};
  }
}

export function listVehicleProfiles(storage) {
  const profiles = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(profilePrefix)) continue;
    try {
      const profile = JSON.parse(storage.getItem(key));
      if (profile && [profile.id, profile.name, profile.vehicle, profile.variantId]
        .every(value => typeof value === 'string' && value)) profiles.push(profile);
    } catch {
      // Keep other profiles available if one stored entry is damaged.
    }
  }
  return profiles.sort((a, b) => a.name.localeCompare(b.name));
}

export function addVehicleProfile(storage, name, vehicle, variantId) {
  const profile = { id: crypto.randomUUID(), name: name.trim(), vehicle, variantId };
  if (!profile.name || !vehicle || !variantId) throw new Error('Choose a vehicle and variant and enter a name.');
  storage.setItem(profilePrefix + profile.id, JSON.stringify(profile));
  return profile;
}

export function renameVehicleProfile(storage, profile, name) {
  const updated = { ...profile, name: name.trim() };
  if (!updated.name) throw new Error('Enter a vehicle name.');
  storage.setItem(profilePrefix + profile.id, JSON.stringify(updated));
  return updated;
}

export function vehicleProfileMetadata(profile) {
  return profile ? { vehicleProfileId: profile.id, vehicleProfileName: profile.name } : {};
}

export function activeVehicleProfileMetadata(storage) {
  const selection = readVehicleSelection(storage);
  if (!selection.profileId) return {};
  try {
    const profile = listVehicleProfiles(storage).find(({ id, vehicle, variantId }) =>
      id === selection.profileId && vehicle === selection.vehicle && variantId === selection.variant);
    return vehicleProfileMetadata(profile);
  } catch {
    return {};
  }
}

const dashboardKey = (vehicle, variantId, profileId) => dashboardPrefix + JSON.stringify([vehicle, variantId, profileId]);

export function dashboardPreset(storage, vehicle, variantId, profileId) {
  try {
    const pins = JSON.parse(storage.getItem(dashboardKey(vehicle, variantId, profileId)));
    return Array.isArray(pins) ? pins.filter(pin => pin && typeof pin.ecu === 'string' &&
      typeof pin.modelKey === 'string' && /^(?:[0-9A-F]{2}|[0-9A-F]{4})$/.test(pin.parameter)) : [];
  } catch {
    return [];
  }
}

export function saveDashboardPreset(storage, vehicle, variantId, profileId, pins) {
  storage.setItem(dashboardKey(vehicle, variantId, profileId), JSON.stringify(pins));
}

export function deleteVehicleProfile(storage, profile) {
  storage.removeItem(dashboardKey(profile.vehicle, profile.variantId, profile.id));
  storage.removeItem(profilePrefix + profile.id);
}
