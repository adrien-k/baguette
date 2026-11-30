// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConfigList, ConfigListEmpty, ConfigListGroup, ConfigListItem } from '../ConfigList.jsx';
import {
  ConfigActionButton,
  ConfigAddButton,
  ConfigEditButton,
  ConfigRemoveButton,
  TestConnectionButton,
} from '../ConfigActionButtons.jsx';
import ConnectionCheckResult from '../ConnectionCheckResult.jsx';

afterEach(cleanup);

describe('ConfigList and ConfigActionButtons', () => {
  it('renders ConfigListItem with leading, body, actions, and footer slots', () => {
    const onEdit = vi.fn();
    const onRemove = vi.fn();
    const onTest = vi.fn();

    render(
      <ConfigList>
        <ConfigListItem
          leading={<span data-testid="lead">L</span>}
          actions={
            <>
              <TestConnectionButton size="sm" label="Test" onClick={onTest} />
              <ConfigEditButton onClick={onEdit} />
              <ConfigRemoveButton onClick={onRemove} />
            </>
          }
          footer={<div data-testid="foot">Footer</div>}
        >
          <span>Item title</span>
        </ConfigListItem>
      </ConfigList>
    );

    expect(screen.getByTestId('lead').textContent).toBe('L');
    expect(screen.getByText('Item title')).toBeTruthy();
    expect(screen.getByTestId('foot').textContent).toBe('Footer');

    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    expect(onTest).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('renders ConfigListEmpty and ConfigListGroup', () => {
    render(
      <div>
        <ConfigListEmpty>Nothing here.</ConfigListEmpty>
        <ConfigListGroup title="acme">
          <ConfigListItem>repo-one</ConfigListItem>
        </ConfigListGroup>
      </div>
    );

    expect(screen.getByText('Nothing here.')).toBeTruthy();
    expect(screen.getByText('acme')).toBeTruthy();
    expect(screen.getByText('repo-one')).toBeTruthy();
  });

  it('disables TestConnectionButton and ConfigRemoveButton when busy', () => {
    render(
      <div>
        <ConfigAddButton>Add item</ConfigAddButton>
        <ConfigActionButton>Refresh</ConfigActionButton>
        <TestConnectionButton testing />
        <ConfigRemoveButton busy busyLabel="Deleting…" />
      </div>
    );

    expect(screen.getByRole('button', { name: 'Add item' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Testing…' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Deleting…' }).disabled).toBe(true);
  });

  it('renders ConnectionCheckResult checks and extra notice', () => {
    render(
      <ConnectionCheckResult
        result={{
          ok: false,
          base_url: 'https://api.example.com',
          checks: [
            { id: 'reach', ok: true, label: 'Reachable' },
            { id: 'auth', ok: false, label: 'Auth failed', detail: '401' },
          ],
        }}
        extraNotice={<p>Needs token.</p>}
      />
    );

    expect(screen.getByText('https://api.example.com')).toBeTruthy();
    expect(screen.getByText('Reachable')).toBeTruthy();
    expect(screen.getByText('Auth failed — 401')).toBeTruthy();
    expect(screen.getByText('Needs token.')).toBeTruthy();
  });
});
