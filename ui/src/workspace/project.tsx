import { useState } from 'preact/hooks';
import { PageBoard } from '../pages/board/index.ts';
import { ProjectStatistics } from './statistics.tsx';
import { openPageTab, projectWindow, records, serves } from './model.ts';

export function ProjectPage({project, visible = true}: {project: string; visible?: boolean}) {
  const [statistics, showStatistics] = useState(false);
  if (!visible) return null;
  return <PageBoard project={project} projectName={records.projects.get(project)?.name ?? project}
    openPage={projectWindow ? undefined : (address) => openPageTab(project, address)}
    statistics={serves('usage.read') ? showStatistics : undefined} statisticsView={statistics && <ProjectStatistics project={project}/>}/>;
}
