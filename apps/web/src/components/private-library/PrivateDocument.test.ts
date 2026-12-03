import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PrivateDocument } from './PrivateDocument';
import type { KnowledgeDocument } from './private-api';

describe('private document extraction and correction', () => {
  it.each([
    ['image/png', 'Original OCR text'],
    ['image/jpeg', 'Original OCR text'],
    ['application/pdf', 'Original PDF extraction'],
    ['text/plain', 'Original extracted text'],
  ])('labels %s source separately and preserves it as read-only after review', (mimeType, label) => {
    const doc: KnowledgeDocument = {
      id: 'fixture', filename: 'fixture', mimeType, status: 'reviewed',
      extractedText: 'Machine extraction fixture', reviewedText: 'Human correction fixture',
      included: true, revision: 2, createdAt: '', updatedAt: '',
    };
    const html = renderToStaticMarkup(createElement(PrivateDocument, {
      doc, update: vi.fn(), reload: vi.fn(), remove: vi.fn(),
    }));

    expect(html).toContain(label);
    expect(html).toContain('Reviewed correction');
    expect(html).toMatch(/<textarea[^>]*readonly=""[^>]*>Machine extraction fixture<\/textarea>/i);
    expect(html).toMatch(/<textarea(?:(?!readonly)[^>])*?>Human correction fixture<\/textarea>/i);
  });
});
