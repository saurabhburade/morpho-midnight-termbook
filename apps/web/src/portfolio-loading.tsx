import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export function PortfolioTableSkeleton({
  view,
  framed = true,
  showPositionRate = false,
}: {
  view: "positions" | "quotes";
  framed?: boolean;
  showPositionRate?: boolean;
}) {
  const columns =
    view === "positions"
      ? [
          "Position",
          "Amount",
          ...(showPositionRate ? ["Rate"] : []),
          "Maturity",
          "Collateral",
          "Health factor",
          "Actions",
        ]
      : [
          "Quote",
          "Amount / remaining",
          "Fixed APR",
          "Term / expiry",
          "Collateral cap",
          "Status",
          "Actions",
        ];
  const table = (
    <Table
      className={`portfolio-table portfolio-${view}-table`}
      data-show-rate={showPositionRate || undefined}
      aria-label={`Loading ${view}`}
      aria-busy="true"
    >
      <TableCaption className="sr-only">
        <span role="status">Loading your {view}…</span>
      </TableCaption>
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <TableHead scope="col" key={column}>
              {column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody aria-hidden="true">
        {[1, 2, 3].map((row) => (
          <TableRow key={row}>
            {columns.map((column, index) => (
              <TableCell key={column}>
                {index === 0 ? (
                  <div className="portfolio-table-asset">
                    <Skeleton className="size-6 shrink-0 rounded-full" />
                    <div className="flex min-w-0 flex-col gap-2">
                      <Skeleton className="h-4 w-16 max-w-full" />
                      <Skeleton className="h-3 w-24 max-w-full" />
                    </div>
                  </div>
                ) : index === columns.length - 1 ? (
                  <Skeleton className="ml-auto h-8 w-20 max-w-full rounded-full" />
                ) : (
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-4 w-24 max-w-full" />
                    <Skeleton className="h-3 w-16 max-w-full" />
                  </div>
                )}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  if (!framed) return table;
  return (
    <Card className="portfolio-table-card gap-0 py-0" aria-busy="true">
      <CardHeader className="sr-only">
        <CardTitle>{view === "positions" ? "Positions" : "Quotes"}</CardTitle>
        <CardDescription>Loading your {view}.</CardDescription>
      </CardHeader>
      <CardContent className="p-0">{table}</CardContent>
    </Card>
  );
}
