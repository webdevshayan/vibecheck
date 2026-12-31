import type { MetadataRoute } from 'next';
import { getAppConfig } from '@/lib/config';

/**
 * robots.txt (SEO review 2026-12): public pages are crawlable; the live
 * progress pages (/review/) and machine endpoints (/api/) are not. The
 * per-slug share pages are public by design.
 */
export default function robots(): MetadataRoute.Robots {
  const siteUrl = getAppConfig().siteUrl;
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/review/', '/api/'],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
