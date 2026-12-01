import { notFound } from 'next/navigation';
import { getCampaignDetail, newCampaignDetail } from '@/lib/campaignDetail';
import { parseAudience, type TargetFilters, type TargetResult } from '@/lib/targeting';
import { CampaignBuilder } from '../CampaignBuilder';
import { findTargets } from '../targeting';

export const dynamic = 'force-dynamic';

/**
 * B2 · Campaign builder. /campaigns/new is the empty builder; any id from the
 * B1 list opens that campaign. Step 1 runs the campaign's audience against the
 * mock Salesforce data on the server, so the client list is there on first paint.
 */
export default async function CampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ audience?: string }> }) {
  const { id } = await params;
  const { audience } = await searchParams;
  const detail = id === 'new' ? newCampaignDetail(audience ?? '') : getCampaignDetail(id);
  if (!detail) notFound();

  let filters: TargetFilters | null = null;
  let result: TargetResult | null = null;
  if (detail.audience.query.trim()) {
    filters = parseAudience(detail.audience.query);
    result = await findTargets(filters);
  }

  return <CampaignBuilder detail={detail} targets={{ filters, result }} />;
}
