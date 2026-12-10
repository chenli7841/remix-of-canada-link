import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { listDeliveryProofs } from "@/lib/driver.functions";
import { DeliveryPhotoViewer } from "./DeliveryPhotoViewer";
import { useDriverLanguage } from "@/lib/driver-language";
import { useState } from "react";
export function DeliveryBatchPhotos({
  batchId,
  customerCode,
  version = 0,
  lazy = false,
}: {
  batchId: string;
  customerCode: string;
  version?: number;
  lazy?: boolean;
}) {
  const { t: tr } = useDriverLanguage();
  const read = useServerFn(listDeliveryProofs);
  const [opened, setOpened] = useState(!lazy);
  const q = useQuery({
    queryKey: ["delivery-proofs", batchId, customerCode, version],
    queryFn: () => read({ data: { batchId, customerCode } }),
    enabled: opened,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!opened) return <button type="button" className="min-h-11 text-sm text-sky-300 underline" onClick={() => setOpened(true)}>{tr("查看派送照片")}</button>;
  if (q.isLoading) return <p className="text-sm">{tr("正在加载派送照片…")}</p>;
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-red-500">
        {tr("照片读取失败")}
        <button onClick={() => void q.refetch()}>{tr("重试")}</button>
      </p>
    );
  return (
    <DeliveryPhotoViewer
      items={(q.data ?? []).map((p) => ({
        id: p.id,
        code: customerCode,
        delivery_photo_urls: [p.url],
      }))}
    />
  );
}
