import Link from 'next/link';
import { PrivateLibrary } from '@/components/private-library/PrivateLibrary';

export default function KnowledgePage() {
  return (
    <div className="page">
      <header className="hero">
        <div>
          <span className="pill accent">Local only</span>
          <h2>Private research library</h2>
          <p>Upload files you have rights to use, verify the extracted text, and choose what is searchable.</p>
          <p>Your files, text and searches stay on localhost. They are not sent to or analyzed by GPT.</p>
        </div>
      </header>
      <PrivateLibrary />
      <div><Link className="btn btn-ghost" href="/copilot">Back to Copilot</Link></div>
    </div>
  );
}
