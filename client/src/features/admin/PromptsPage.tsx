import ConfigPage from './ConfigPage';

// /admin/prompts (docs/05 §5.12.5): the prompt files of the agent, with versions.
export default function PromptsPage() {
  return <ConfigPage page="prompts" kinds={['prompt']} />;
}
