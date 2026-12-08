import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

export interface MethodologySectionProps {
  title: string;
  objective?: ReactNode;
  formulas?: { label: string; expr: string; note?: ReactNode }[];
  data?: ReactNode;
  assumptions?: ReactNode;
  procedure?: ReactNode;
  validation?: ReactNode;
  limitations?: ReactNode;
  version?: ReactNode;
}

/** Presentation only: missing documentation stays visible; no model status is inferred. */
export function MethodologySection(props: MethodologySectionProps) {
  const formulas = props.formulas?.length ? props.formulas.map(({ label, expr, note }) => (
    <div key={label} className="space-y-2">
      <h5 className="font-medium text-foreground">{label}</h5>
      <div className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-sm">{expr}</div>
      {note && <div>{note}</div>}
    </div>
  )) : undefined;
  const sections: [string, ReactNode][] = [
    ['Objective and use case', props.objective],
    ['Formulas and notation', formulas],
    ['Input data, source and conventions', props.data],
    ['Assumptions', props.assumptions],
    ['Implementation and estimation procedure', props.procedure],
    ['Validation and diagnostics', props.validation],
    ['Limitations and when not to rely on outputs', props.limitations],
    ['Reproducibility and version', props.version],
  ];
  return (
    <Card>
      <Collapsible>
        <CollapsibleTrigger className="group w-full rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">{props.title}</CardTitle>
            <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 transition-transform group-data-[state=open]:rotate-180" />
          </CardHeader>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="space-y-5 text-sm leading-relaxed text-muted-foreground">
            {sections.map(([heading, content]) => (
              <section key={heading} className="space-y-2">
                <h4 className="font-semibold text-foreground">{heading}</h4>
                <div>{content ?? <span className="italic">Not documented yet</span>}</div>
              </section>
            ))}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
