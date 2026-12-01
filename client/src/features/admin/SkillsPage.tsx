import ConfigPage from './ConfigPage';

// /admin/skills, "Skills & tools" (docs/05 §5.12.5): a list of skills and a list of tools, with versions.
export default function SkillsPage() {
  return <ConfigPage page="skills" kinds={['skill', 'tool']} />;
}
