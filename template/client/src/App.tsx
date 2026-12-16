import {
  createBrowserRouter,
  isRouteErrorResponse,
  RouterProvider,
  Link,
  NavLink,
  Outlet,
  useLocation,
  useRouteError,
} from 'react-router';
import { useState } from 'react';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  useIsMobile,
} from '@databricks/appkit-ui/react';
import { FileQuestionMark, Menu, TriangleAlert } from 'lucide-react';
{{- if .plugins.agents}}
import { AgentChat } from './pages/agents/AgentChat';
{{- end}}
{{- if .plugins.analytics}}
import { AnalyticsPage } from './pages/analytics/AnalyticsPage';
{{- end}}
{{- if .plugins.lakebase}}
import { LakebasePage } from './pages/lakebase/LakebasePage';
{{- end}}
{{- if .plugins.genie}}
import { GeniePage } from './pages/genie/GeniePage';
{{- end}}
{{- if .plugins.files}}
import { FilesPage } from './pages/files/FilesPage';
{{- end}}
{{- if .plugins.serving}}
import { ServingPage } from './pages/serving/ServingPage';
{{- end}}
{{- if .plugins.aiSearch}}
import { AiSearchPage } from './pages/ai-search/AiSearchPage';
{{- end}}
{{- if .plugins.jobs}}
import { JobsPage } from './pages/jobs/JobsPage';
{{- end}}
{{- if .plugins.mcp}}
import { McpPage } from './pages/mcp/McpPage';
{{- end}}

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  `px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
    isActive
      ? 'bg-primary text-primary-foreground'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`;

const mobileNavLinkClass = ({ isActive }: { isActive: boolean }) =>
  `block px-3 py-2 rounded-md text-sm font-medium transition-colors ${
    isActive
      ? 'bg-primary text-primary-foreground'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`;

type NavLinkClassFn = (props: { isActive: boolean }) => string;

function NavLinks({ className, linkClass, onClick }: { className?: string; linkClass: NavLinkClassFn; onClick?: () => void }) {
  return (
    <nav className={className}>
      <NavLink to="/" end className={linkClass} onClick={onClick}>
        Home
      </NavLink>
{{- if .plugins.agents}}
      <NavLink to="/agents" className={linkClass} onClick={onClick}>
        Agents
      </NavLink>
{{- end}}
{{- if .plugins.analytics}}
      <NavLink to="/analytics" className={linkClass} onClick={onClick}>
        Analytics
      </NavLink>
{{- end}}
{{- if .plugins.lakebase}}
      <NavLink to="/lakebase" className={linkClass} onClick={onClick}>
        Lakebase
      </NavLink>
{{- end}}
{{- if .plugins.genie}}
      <NavLink to="/genie" className={linkClass} onClick={onClick}>
        Genie
      </NavLink>
{{- end}}
{{- if .plugins.files}}
      <NavLink to="/files" className={linkClass} onClick={onClick}>
        Files
      </NavLink>
{{- end}}
{{- if .plugins.serving}}
      <NavLink to="/serving" className={linkClass} onClick={onClick}>
        Serving
      </NavLink>
{{- end}}
{{- if .plugins.aiSearch}}
      <NavLink to="/ai-search" className={linkClass} onClick={onClick}>
        AI Search
      </NavLink>
{{- end}}
{{- if .plugins.jobs}}
      <NavLink to="/jobs" className={linkClass} onClick={onClick}>
        Jobs
      </NavLink>
{{- end}}
{{- if .plugins.mcp}}
      <NavLink to="/mcp-server" className={linkClass} onClick={onClick}>
        MCP Server
      </NavLink>
{{- end}}
    </nav>
  );
}

function Layout() {
  const isMobile = useIsMobile();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className="border-b px-4 md:px-6 py-3 flex items-center gap-4">
        <h1 className="text-lg font-semibold text-foreground">{{.projectName}}</h1>
        {/* Desktop nav — hidden below md breakpoint */}
        <NavLinks className="hidden md:flex gap-1" linkClass={navLinkClass} />
        {/* Mobile nav — visible below md breakpoint */}
        <div className="ml-auto md:hidden">
          {/* Gate on isMobile so the portaled sheet can't linger on desktop
              (replaces a set-state-in-effect reset). */}
          <Sheet open={mobileNavOpen && isMobile} onOpenChange={setMobileNavOpen}>
            <Button variant="ghost" size="icon" onClick={() => setMobileNavOpen(true)}>
              <Menu className="h-5 w-5" />
              <span className="sr-only">Open navigation</span>
            </Button>
            <SheetContent side="left">
              <SheetHeader>
                <SheetTitle>Navigation</SheetTitle>
              </SheetHeader>
              <NavLinks className="flex flex-col gap-1" linkClass={mobileNavLinkClass} onClick={() => setMobileNavOpen(false)} />
            </SheetContent>
          </Sheet>
        </div>
      </header>

      <main className="flex-1 p-4 md:p-6">
        <Outlet />
      </main>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    // Replaces React Router's default error page; a route's own errorElement wins over it.
    errorElement: <RouteErrorPage />,
    children: [
      { path: '/', element: <HomePage /> },
{{- if .plugins.agents}}
      { path: '/agents', element: <AgentChat /> },
{{- end}}
{{- if .plugins.analytics}}
      { path: '/analytics', element: <AnalyticsPage /> },
{{- end}}
{{- if .plugins.lakebase}}
      { path: '/lakebase', element: <LakebasePage /> },
{{- end}}
{{- if .plugins.genie}}
      { path: '/genie', element: <GeniePage /> },
{{- end}}
{{- if .plugins.files}}
      { path: '/files', element: <FilesPage /> },
{{- end}}
{{- if .plugins.serving}}
      { path: '/serving', element: <ServingPage /> },
{{- end}}
{{- if .plugins.aiSearch}}
      { path: '/ai-search', element: <AiSearchPage /> },
{{- end}}
{{- if .plugins.jobs}}
      { path: '/jobs', element: <JobsPage /> },
{{- end}}
{{- if .plugins.mcp}}
      { path: '/mcp-server', element: <McpPage /> },
{{- end}}
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}

// `data-appkit-template-home` marks the placeholder home: remove it with the page.
function HomePage() {
  return (
    <div data-appkit-template-home className="max-w-2xl mx-auto space-y-6 mt-8">
      <div className="text-center">
        <h2 className="text-3xl font-bold mb-2 text-foreground">
          Welcome to your Databricks App
        </h2>
        <p className="text-lg text-muted-foreground">
          Powered by Databricks AppKit
        </p>
      </div>

      <Card className="shadow-lg">
        <CardHeader>
          <CardTitle>Getting Started</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">Your app is ready. Explore the resources below to continue building.</p>
          <ul className="space-y-2 text-sm">
            <li>
              <a
                href="https://github.com/databricks/appkit"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline underline-offset-4 hover:text-primary/80"
              >
                AppKit on GitHub →
              </a>
            </li>
            <li>
              <a
                href="https://developers.databricks.com/docs/appkit/v0/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline underline-offset-4 hover:text-primary/80"
              >
                AppKit documentation →
              </a>
            </li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}

// A route that throws, or a route error response such as a loader's 404, renders this instead of the page.
function RouteErrorPage() {
  const error = useRouteError();
  const notFound = isNotFound(error);

  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">{notFound ? <FileQuestionMark /> : <TriangleAlert />}</EmptyMedia>
        <EmptyTitle>{notFound ? 'Page not found' : 'Something went wrong'}</EmptyTitle>
        <EmptyDescription>
          {notFound
            ? 'There is no page at this address.'
            : 'An unexpected error occurred. Reload the page, or go back to the home page.'}
        </EmptyDescription>
      </EmptyHeader>
      {/* The error's details help while developing; a deployed app never shows them. */}
      {import.meta.env.DEV && (
        <pre className="max-h-80 w-full max-w-2xl overflow-auto rounded-md bg-muted p-3 text-left text-xs whitespace-pre-wrap text-muted-foreground">
          {errorDetails(error)}
        </pre>
      )}
      <EmptyContent className="flex-row justify-center">
        {/* A reload can recover from a thrown error; on a 404 it repeats the miss. */}
        <Button variant={notFound ? 'outline' : 'default'} onClick={() => window.location.reload()}>
          Reload
        </Button>
        <Button variant={notFound ? 'default' : 'outline'} asChild>
          <Link to="/">Back to home</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

// Runs in production too: a thrown object's getter (e.g. `status`) can throw, then it's a plain error.
function isNotFound(error: unknown): boolean {
  try {
    return isRouteErrorResponse(error) && error.status === 404;
  } catch {
    return false;
  }
}

function errorDetails(error: unknown): string {
  try {
    if (isRouteErrorResponse(error)) {
      const data = typeof error.data === 'string' ? `\n${error.data}` : '';
      return `${error.status} ${error.statusText}${data}`;
    }
    if (error instanceof Error) return error.stack ?? error.message;
    return String(error);
  } catch {
    // String() throws for a value without toString (Object.create(null)), and so can a getter on it.
    return "The error can't be shown as text.";
  }
}

function NotFoundPage() {
  const { pathname } = useLocation();

  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileQuestionMark />
        </EmptyMedia>
        <EmptyTitle>Page not found</EmptyTitle>
        <EmptyDescription>
          There is no page at <code className="break-all">{pathname}</code>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild>
          <Link to="/">Back to home</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
