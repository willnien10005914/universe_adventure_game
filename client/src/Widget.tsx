import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { widgetId } from "./spaceTarget";
import { Progress, Status, WidgetFrame } from "./widget-kit";

export function Widget() {
  const query = useQuery({
    queryKey: ["mission"],
    queryFn: () => api.getState({}),
    refetchInterval: 60000,
  });
  const state = query.data?.state;
  const catalog = query.data?.catalog;
  // Short names only: widget boxes are small and long names get cut off.
  const destName = (id: string) =>
    (catalog?.destinations.find((d) => d.id === id)?.name ?? id).replace(/（.*）$/, "");

  let content: React.ReactNode;
  if (!state) {
    content = <Status label="宇宙任務" state="連線中…" />;
  } else if (state.phase === "prelaunch") {
    content = <Status label="宇宙任務" state="台北待命" detail="尚未出發，開啟遊戲準備發射" />;
  } else if (state.phase === "traveling" && state.leg) {
    const frac = Math.min(1, state.leg.traveledKm / state.leg.distanceKm);
    content = (
      <Progress
        label={`航向 ${destName(state.leg.toId)}`}
        value={Math.round(frac*100)}
        goal={100}
        unit="%"
        caption={`船體 ${Math.round(state.hull)}%・${state.crew.length} 名船員`}
      />
    );
  } else {
    content = (
      <Status
        label="宇宙任務"
        state={state.currentId === "earth" ? "地球軌道" : destName(state.currentId)}
        detail={`${state.currentId === "earth" ? "台北上空待命" : "停靠中"}・船體 ${Math.round(state.hull)}%・${state.crew.length} 名船員`}
      />
    );
  }
  return (
    <WidgetFrame surface>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        {content}
      </div>
    </WidgetFrame>
  );
}
