import { describe, it, expect } from 'vitest';
import {
  buildMergeFailureFixMessage,
  isMergeSucceededArchiveFailed,
  mergeFailureToastLabel,
} from '../mergeSessionErrors.js';

describe('mergeSessionErrors', () => {
  it('detects merge success with archive failure', () => {
    const err = {
      message: 'PR merged successfully, but archiving failed: disk full',
    };
    expect(isMergeSucceededArchiveFailed(err)).toBe(true);
    expect(mergeFailureToastLabel(err)).toBe('PR merged, but archiving failed');
  });

  it('uses default label for other merge errors', () => {
    expect(mergeFailureToastLabel({ message: 'Conflict' })).toBe('Failed to merge PR');
  });
});

describe('buildMergeFailureFixMessage', () => {
  it('posts the GitHub merge error and PR context instead of git-sync instructions', () => {
    const message = buildMergeFailureFixMessage({
      error: 'Pull Request is not mergeable',
      prNumber: 42,
      baseBranch: 'main',
    });

    expect(message).toBe(
      [
        'Merging pull request #42 into main failed.',
        'Please fix the problem and retry the merge.',
        '',
        'Error:',
        'Pull Request is not mergeable',
      ].join('\n')
    );
    expect(message).not.toMatch(/GitPull/i);
    expect(message).not.toMatch(/sync with the latest changes/i);
  });

  it('posts the local merge error and base-branch context', () => {
    const message = buildMergeFailureFixMessage({
      error: {
        message:
          'Merge conflicts while merging into main. Resolve conflicts in the repository and try again.\n\nCONFLICT (content): Merge conflict in src/app.js',
      },
      localMerge: true,
      baseBranch: 'main',
    });

    expect(message).toContain('Merging this session branch into main locally failed.');
    expect(message).toContain('CONFLICT (content): Merge conflict in src/app.js');
    expect(message).not.toMatch(/GitPull/i);
  });

  it('omits the Error section when no message is available', () => {
    const message = buildMergeFailureFixMessage({ localMerge: true, baseBranch: 'develop' });
    expect(message).toBe(
      'Merging this session branch into develop locally failed.\nPlease fix the problem and retry the merge.'
    );
  });
});
