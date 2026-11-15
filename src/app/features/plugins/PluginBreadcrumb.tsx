import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '../../components/ui/breadcrumb';
import { Button } from '../../components/ui/button';
import { navigate } from '../../state/ui';

export function PluginBreadcrumb({ current }: { current?: string }) {
  return <Breadcrumb className="no-drag min-w-0">
    <BreadcrumbList>
      {current && <>
        <BreadcrumbItem className="shrink-0">
          <BreadcrumbLink asChild><Button variant="ghost" className="h-auto p-0 text-[15px] font-normal leading-tight text-muted-foreground hover:bg-transparent" onClick={() => navigate({ feature: 'plugins' })}>Plugins</Button></BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator />
      </>}
      <BreadcrumbItem>
        <h1 className="truncate text-[15px] font-semibold leading-tight"><BreadcrumbPage>{current ?? 'Plugins'}</BreadcrumbPage></h1>
      </BreadcrumbItem>
    </BreadcrumbList>
  </Breadcrumb>;
}
