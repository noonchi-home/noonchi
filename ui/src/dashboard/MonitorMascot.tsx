import "./monitor-mascot.css";

const image = `${import.meta.env.BASE_URL}brand/mascot@1x.webp`;

export function MonitorMascot() {
  return <div data-monitor-mascot aria-hidden="true" className="monitor-mascot-space">
    <span className="monitor-mascot-figure">
      <img src={image} alt="" width={206} height={360} draggable={false} />
      <img src={image} alt="" width={206} height={360} draggable={false} className="monitor-mascot-logo" />
    </span>
  </div>;
}
