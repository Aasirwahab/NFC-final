import { prospectFonts } from './fonts';

export default function ProspectLayout({ children }: LayoutProps<'/c/[code]'>) {
  // display: contents keeps the page's own box exactly where it was; the variables still inherit.
  return (
    <div className={prospectFonts} style={{ display: 'contents' }}>
      {children}
    </div>
  );
}
