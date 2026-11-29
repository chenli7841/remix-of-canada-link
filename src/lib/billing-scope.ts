export type BillingScope = 'standard' | 'commercial';
export const billingScopeOfRoute = (code: unknown): BillingScope => ['TY','TA'].includes(String(code ?? '').toUpperCase()) ? 'commercial' : 'standard';
export const billingScopeLabel = (scope: unknown) => scope === 'commercial' ? '商业线路' : '普通线路';
export const billingKey = (code: string, scope: BillingScope) => `${code}::${scope}`;
export function validBillingScope(scope: unknown): BillingScope {
  if (scope == null) return 'standard';
  if (scope !== 'standard' && scope !== 'commercial') throw new Error('无效的账单类别');
  return scope;
}
