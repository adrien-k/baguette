// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import Alert from '../Alert.jsx';

afterEach(cleanup);

describe('Alert', () => {
  it('renders variant="danger" with the danger banner tokens', () => {
    render(<Alert variant="danger">Could not save settings</Alert>);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Could not save settings');
    expect(alert.className).toContain('bg-soft-danger/30');
    expect(alert.className).toContain('border-danger/40');
    expect(alert.className).toContain('text-danger');
    expect(alert.querySelector('svg')).not.toBeNull();
  });
});
