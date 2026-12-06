export declare const HAT_MATH_DIR: string;
export declare const KIOSK_OVERLAY_DIR: string;
export declare const KIOSK_HAT_MATH_DIR: string;
export declare const SYNCED_FILES: string[];
export interface UnresolvableSpecifier {
  file: string;
  specifier: string;
}
export declare function renderSyncedContent(filename: string): string;
export declare function findUnresolvableOverlaySpecifiers(
  dir?: string,
): UnresolvableSpecifier[];
export declare function syncKioskHatMath(): void;
