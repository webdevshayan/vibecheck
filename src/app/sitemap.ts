import type { MetadataRoute } from 'next';
import { getAppConfig } from '@/lib/config';
import { listRecentDone } from '@/lib/db/reviews';

/**
 * sitemap.xml (SEO review 2026-12): the landing page plus the most recent
 * public share pages (done reviews). The DB read is best-effort — a DB hiccup
 * (or the degraded per-instance /tmp runtime) must still serve a valid
 * sitemap with the landing entry, never a 500.
 */
export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = getAppConfig().siteUrl;
  const entries: MetadataRoute.Sitemap = [
    { url: siteUrl, changeFrequency: 'daily', priority: 1 },
  ];
  try {
    const rows = await listRecentDone(100);
    for (const row of rows) {
      if (!row.slug) continue;
      entries.push({
        url: `${siteUrl}/r/${row.slug}`,
        lastModified: new Date(row.createdAt),
        changeFrequency: 'monthly',
        priority: 0.7,
      });
    }
  } catch {
    // Landing-only sitemap on DB failure — never 500.
  }
  return entries;
}
