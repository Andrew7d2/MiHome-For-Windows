// SPDX-License-Identifier: GPL-3.0-or-later
export {
  MijiaClient,
  validateSession,
  normalizeHomes,
  normalizeDevices,
  normalizePropertyResults,
  confirmCommand,
} from './client';
export { normalizeSpec, validatePropertyValue, energySource, normalizeEnergyRecords } from './spec';
export { normalizePropertyHistory } from './history';
export * from './types';
