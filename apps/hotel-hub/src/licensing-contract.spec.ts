// The Platform Kit licence contract, run against the @platform/licensing build hotel-hub has installed
// (the hub verifies tenant licences with acceptKeySet, findKey and evaluateLicense from it).
// require() because "moduleResolution": "node" does not read the package's "exports" map, which is
// the only place the ./contract subpath exists; Jest's resolver does read it.
const { runLicenseContract } = require('@platform/licensing/contract') as {
  runLicenseContract(t: { describe(name: string, fn: () => void): void; it(name: string, fn: () => void): void }): void;
};

runLicenseContract({ describe, it });
