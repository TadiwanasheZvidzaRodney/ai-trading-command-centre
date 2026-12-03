import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PrivateVersions, ReviewVersionList } from './PrivateVersions';

describe('private review versions', () => {
  it('offers an on-demand control without fetching on initial render', () => {
    const versions = vi.fn();
    const html = renderToStaticMarkup(createElement(PrivateVersions, {
      documentId: 'local-id', api: { versions }, onUnauthorized: vi.fn(),
    }));

    expect(html).toContain('View prior reviews');
    expect(html).toContain('aria-expanded="false"');
    expect(versions).not.toHaveBeenCalled();
  });

  it('renders revision metadata and escapes untrusted historical text', () => {
    const html = renderToStaticMarkup(createElement(ReviewVersionList, {
      versions: [
        { revision: 3, text: '<script>synthetic</script>', included: true, updatedAt: '2026-02-01T10:00:00Z' },
        { revision: 2, text: 'Previous draft', included: false, updatedAt: '2026-01-01T10:00:00Z' },
      ],
    }));

    expect(html).toContain('Revision 3');
    expect(html).toContain('Included at this revision');
    expect(html).toContain('Excluded at this revision');
    expect(html).toContain('2026-02-01T10:00:00Z');
    expect(html).toContain('&lt;script&gt;synthetic&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(renderToStaticMarkup(createElement(ReviewVersionList, { versions: [] }))).toContain('No prior reviews');
  });
});
