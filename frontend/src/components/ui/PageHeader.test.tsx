import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { PageHeader, type PageHeaderProps } from './PageHeader';

function renderHeader(props: PageHeaderProps) {
  const router = createMemoryRouter([{ path: '/', element: <PageHeader {...props} /> }]);
  return render(<RouterProvider router={router} />);
}

describe('PageHeader (AU Native, 21 Dec)', () => {
  it('the title is the page h1 in Playfair 400, ink (not AU Red, not bold)', () => {
    renderHeader({ title: 'Book a court' });
    const h1 = screen.getByRole('heading', { level: 1, name: 'Book a court' });
    expect(h1).toHaveClass('font-display', 'font-normal', 'text-ink');
    expect(h1.className).not.toMatch(/text-au-red|font-bold|font-semibold|uppercase/);
  });

  // A long word in the title (a court or sport name) wrapped nowhere at 200% text on a 320 px
  // phone, so the page scrolled sideways (QA 25 Dec 2026).
  it('lets a long title word wrap instead of widening the page', () => {
    renderHeader({ title: 'Supercalifragilisticexpialidocious' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('wrap-anywhere');
  });

  it('shows the subtitle and the eyebrow line in slate', () => {
    renderHeader({
      title: 'Today',
      subtitle: 'Who booked each court',
      eyebrow: 'Thursday 11 December',
    });
    expect(screen.getByText('Who booked each court')).toHaveClass('text-slate');
    expect(screen.getByText('Thursday 11 December')).toHaveClass('text-slate');
  });

  it('leaves out the subtitle, eyebrow, actions and back link when not given', () => {
    const { container } = renderHeader({ title: 'History' });
    expect(container.querySelectorAll('p')).toHaveLength(0);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('a back link goes where it says, with a 44 px target', () => {
    renderHeader({ title: 'Rules', back: { to: '/admin/more', label: 'More' } });
    const back = screen.getByRole('link', { name: 'More' });
    expect(back).toHaveAttribute('href', '/admin/more');
    expect(back).toHaveClass('min-h-11');
    expect(back.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders actions beside the title', () => {
    renderHeader({
      title: 'Staff & roles',
      actions: <button type="button">Add staff member</button>,
    });
    expect(screen.getByRole('button', { name: 'Add staff member' })).toBeInTheDocument();
    // On desktop the actions keep their width so two buttons stay on one row; without it a long
    // subtitle squeezed them and they wrapped (22 Dec 2026).
    expect(screen.getByRole('button', { name: 'Add staff member' }).parentElement).toHaveClass(
      'md:shrink-0',
    );
  });

  it('keeps a hostile title as text', () => {
    renderHeader({ title: '<img src=x onerror=alert(1)>' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      '<img src=x onerror=alert(1)>',
    );
    expect(document.querySelector('img')).toBeNull();
  });

  it('takes extra classes on the header', () => {
    const { container } = renderHeader({ title: 'More', className: 'max-lg:sr-only' });
    expect(container.querySelector('header')).toHaveClass('max-lg:sr-only');
  });
});
