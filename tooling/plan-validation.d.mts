export type ApkImpact = 'none' | 'rules' | 'bundle' | 'native';

export interface PlannedCheck {
  readonly id: string;
  readonly commands: readonly string[];
  readonly files: readonly string[];
}

export interface ValidationPlan {
  readonly files: readonly string[];
  readonly checks: readonly PlannedCheck[];
  readonly apk: ApkImpact;
  readonly nativeInputs: readonly string[];
  readonly bundleInputs: readonly string[];
  readonly ruleInputs: readonly string[];
}

export function planValidation(files: readonly string[]): ValidationPlan;
export function formatPlan(plan: ValidationPlan, markdown?: boolean): string;
