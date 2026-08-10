"use client";

import * as React from "react";
import { LayoutGrid, List, Plus, Search, SquareStack } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import {
  EmptyState,
  ErrorState,
  PageHeader,
  PageShell,
  Panel,
} from "~/components/primitives/layout";
import { FormRow } from "~/components/forms/form-row";
import { CreateFormDialog } from "~/components/forms/create-form-dialog";
import { useListForms } from "~/hooks/api/form";
import { recencyOf } from "~/lib/date";

type StatusFilter = "all" | "live" | "draft";
type Layout = "row" | "card";

export default function FormsPage() {
  const { forms, isLoading, error } = useListForms();
  const [createOpen, setCreateOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<StatusFilter>("all");
  const [layout, setLayout] = React.useState<Layout>("row");

  const counts = React.useMemo(() => {
    const list = forms ?? [];
    return {
      all: list.length,
      live: list.filter((f) => f.status === "PUBLISHED").length,
      draft: list.filter((f) => f.status === "DRAFT").length,
    };
  }, [forms]);

  const visible = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    return [...(forms ?? [])]
      .filter((form) => {
        if (filter === "live" && form.status !== "PUBLISHED") return false;
        if (filter === "draft" && form.status !== "DRAFT") return false;
        if (!needle) return true;
        return (
          form.title.toLowerCase().includes(needle) ||
          (form.description ?? "").toLowerCase().includes(needle)
        );
      })
      // listForms has no ORDER BY, so ordering is established here.
      .sort((a, b) => recencyOf(b) - recencyOf(a));
  }, [forms, filter, query]);

  const isEmptyAccount = !isLoading && !error && (forms?.length ?? 0) === 0;

  return (
    <PageShell>
      <PageHeader
        eyebrow="Library"
        title="Forms"
        description="Every form you've built, newest first."
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" />
            New form
          </Button>
        }
      />

      {!isEmptyAccount && (
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <Tabs value={filter} onValueChange={(value) => setFilter(value as StatusFilter)}>
            <TabsList>
              <TabsTrigger value="all">
                All <span className="numeric ml-1.5 text-ink-4">{counts.all}</span>
              </TabsTrigger>
              <TabsTrigger value="live">
                Live <span className="numeric ml-1.5 text-ink-4">{counts.live}</span>
              </TabsTrigger>
              <TabsTrigger value="draft">
                Drafts <span className="numeric ml-1.5 text-ink-4">{counts.draft}</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="relative ml-auto w-full sm:w-64">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-4"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search forms"
              aria-label="Search forms"
              className="pl-8"
            />
          </div>

          <ToggleGroup
            type="single"
            value={layout}
            onValueChange={(value) => value && setLayout(value as Layout)}
            aria-label="Layout"
            className="hidden sm:flex"
          >
            <ToggleGroupItem value="row" aria-label="List view">
              <List className="size-4" />
            </ToggleGroupItem>
            <ToggleGroupItem value="card" aria-label="Grid view">
              <LayoutGrid className="size-4" />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      )}

      {error ? (
        <Panel>
          <ErrorState description="Your forms couldn't be loaded just now." />
        </Panel>
      ) : isLoading ? (
        <Panel className="overflow-hidden">
          <div className="divide-y divide-hairline">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-4 py-4">
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-48" />
                  <Skeleton className="h-3 w-72" />
                </div>
                <Skeleton className="h-4 w-8" />
                <Skeleton className="h-8 w-8" />
              </div>
            ))}
          </div>
        </Panel>
      ) : isEmptyAccount ? (
        <Panel>
          <EmptyState
            icon={SquareStack}
            title="No forms yet"
            description="Create your first form, add a few fields, and publish it to start collecting responses."
            action={
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" />
                Create a form
              </Button>
            }
          />
        </Panel>
      ) : visible.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Search}
            title="Nothing matches"
            description={
              query
                ? `No forms match "${query.trim()}".`
                : filter === "live"
                  ? "You haven't published any forms yet."
                  : "You have no drafts."
            }
            action={
              (query || filter !== "all") && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setQuery("");
                    setFilter("all");
                  }}
                >
                  Clear filters
                </Button>
              )
            }
          />
        </Panel>
      ) : layout === "card" ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((form) => (
            <FormRow key={form.id} form={form} layout="card" />
          ))}
        </div>
      ) : (
        <Panel className="overflow-hidden">
          {visible.map((form) => (
            <FormRow key={form.id} form={form} />
          ))}
        </Panel>
      )}

      <CreateFormDialog open={createOpen} onOpenChange={setCreateOpen} />
    </PageShell>
  );
}
