import { createServerFn } from '@tanstack/react-start';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertManagerLevel, operatorName } from './admin-delete.server';

export const setBatchContainerSplit = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { batchId: string; containerType: 'pallet' | 'carton'; containerId: string; split: boolean }) => d)
  .handler(async ({ data, context }) => {
    await assertManagerLevel(context.supabase, context.userId);
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    const { data: result, error } = await (supabaseAdmin as any).rpc('set_batch_container_split_record', {
      p_batch_id: data.batchId, p_container_type: data.containerType, p_container_id: data.containerId,
      p_split: data.split, p_operator_id: context.userId,
      p_operator_name: await operatorName(supabaseAdmin, context.userId),
    });
    if (error) throw new Error(error.message);
    return result;
  });
