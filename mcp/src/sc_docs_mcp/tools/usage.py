from datetime import datetime, timedelta, timezone

from pydantic import BaseModel

from .. import stats


class ToolStat(BaseModel):
    tool: str
    count: int
    errors: int
    avg_duration_ms: float
    avg_result_count: float | None
    last_used: str | None


class UsageStats(BaseModel):
    total_calls: int
    since: str | None
    tools: list[ToolStat]


SQL = """
SELECT
    tool,
    COUNT(*)                              AS count,
    SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS errors,
    AVG(duration_ms)                      AS avg_duration_ms,
    AVG(result_count)                     AS avg_result_count,
    MAX(called_at)                        AS last_used
FROM tool_calls
WHERE (:since IS NULL OR called_at >= :since)
  AND (:tool  IS NULL OR tool = :tool)
GROUP BY tool
ORDER BY count DESC;
"""


def _usage_impl(since_days: int | None = None, tool: str | None = None) -> UsageStats:
    since = None
    if since_days is not None:
        since = (datetime.now(timezone.utc) - timedelta(days=since_days)).isoformat()

    with stats._cursor() as cur:
        rows = cur.execute(SQL, {"since": since, "tool": tool}).fetchall()

    tools = [
        ToolStat(
            tool=r["tool"],
            count=r["count"],
            errors=r["errors"] or 0,
            avg_duration_ms=round(r["avg_duration_ms"] or 0, 2),
            avg_result_count=(
                round(r["avg_result_count"], 2)
                if r["avg_result_count"] is not None
                else None
            ),
            last_used=r["last_used"],
        )
        for r in rows
    ]
    return UsageStats(
        total_calls=sum(t.count for t in tools),
        since=since,
        tools=tools,
    )


def register(mcp):
    @mcp.tool()
    def sc_usage_stats(
        since_days: int | None = None, tool: str | None = None
    ) -> UsageStats:
        """Statistiques d'utilisation des tools MCP sc-docs (nombre d'appels, erreurs, durée moyenne, dernier usage)."""
        return _usage_impl(since_days, tool)
