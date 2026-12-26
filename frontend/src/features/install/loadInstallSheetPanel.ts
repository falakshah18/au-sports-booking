/**
 * The install card's own code (copy and icons): a file of its own, loaded only when the card is
 * due (InstallSheet). A module of its own so tests can make the load fail and then work.
 */
export const loadInstallSheetPanel = () => import('./InstallSheetPanel');
