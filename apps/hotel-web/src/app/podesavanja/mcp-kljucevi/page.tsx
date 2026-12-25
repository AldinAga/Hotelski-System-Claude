import { McpKeys } from '@/components/mcp-keys';

export default function McpKeysPage() {
  return (
    <main className="settings-page">
      <h1 tabIndex={-1}>MCP ključevi</h1>
      <McpKeys />
    </main>
  );
}
