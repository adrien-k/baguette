import { groupReposByOrg } from '../utils/repoDisplayName.js';
import { ConfigListEmpty, ConfigListGroup } from './ConfigList.jsx';

/**
 * Repository rows grouped by GitHub owner org (or trailing "Local" group).
 * @param {object[]} repos
 * @param {string} [emptyMessage]
 * @param {(repo: object) => import('react').ReactNode} renderRepo
 */
export default function GroupedRepositoriesList({ repos, emptyMessage, renderRepo }) {
  if (repos.length === 0) {
    return emptyMessage ? <ConfigListEmpty>{emptyMessage}</ConfigListEmpty> : null;
  }

  const groups = groupReposByOrg(repos);

  return (
    <div className="space-y-5">
      {groups.map((group) => (
        <ConfigListGroup key={group.org} title={group.org}>
          {group.repos.map((r) => renderRepo(r))}
        </ConfigListGroup>
      ))}
    </div>
  );
}
