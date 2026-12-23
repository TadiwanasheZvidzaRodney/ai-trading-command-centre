import { PrivateLibrary } from '@/components/private-library/PrivateLibrary';

export default function KnowledgePage() {
  return (
    <div className="page">
      <p className="muted">Local only · Your files and searches stay on this device and are never sent to GPT.</p>
      <PrivateLibrary />
    </div>
  );
}
