// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import Field from '../Field.jsx';

afterEach(cleanup);

describe('Field', () => {
  it('links the label to its control when htmlFor is set', () => {
    render(
      <Field label="Branch prefix" htmlFor="branch-prefix">
        <input id="branch-prefix" />
      </Field>
    );

    const control = screen.getByLabelText('Branch prefix');
    expect(control.tagName).toBe('INPUT');
    expect(control.id).toBe('branch-prefix');
    expect(screen.getByText('Branch prefix').tagName).toBe('LABEL');
  });

  it('keeps a span when the group is not a single control', () => {
    const { container } = render(
      <Field label="Options">
        <p>Shared with the instance</p>
      </Field>
    );

    expect(container.querySelector('label')).toBeNull();
    expect(screen.getByText('Options').tagName).toBe('SPAN');
  });

  it('names a group with a legend when rendered as a fieldset', () => {
    render(
      <Field asFieldset label="Repositories">
        <input type="checkbox" />
      </Field>
    );

    expect(screen.getByRole('group', { name: 'Repositories' })).toBeTruthy();
  });
});
