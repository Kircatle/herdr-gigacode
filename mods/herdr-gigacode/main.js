import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, knownAgents, props, run, spaces, theme } from "herdr";

export default class GigaCode extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.space = spaces().find(s => s.active);
    this.message = "Checking GigaCode…";
    if (checking()) return;
    cx.spawn(async cx => {
      try {
        const list = await knownAgents({ on: this.space?.machine });
        const entry = list.find(a => a.key === "gigacode");
        this.icon = entry?.icon;
        if (!entry) this.message = "Run install.py from herdr-gigacode to add the menu entry and hooks.";
        else if (!entry.installed) this.message = `Can't find ${entry.run[0]} on PATH in this space.`;
        else this.argv = entry.run;
      } catch {
        this.message = "Could not check the CLI in this space. Reopen the launcher to retry.";
      }
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const start = () => {
      if (!this.argv) return;
      closeOverlay(props().overlay);
      run("tab.new", { space: this.space?.id, argv: this.argv });
    };
    return v_flex().id("gigacode").track_focus(this.handle).w_full().p(16).gap(12)
      .bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "enter") start();
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center().gap(8)
        .when(Boolean(this.icon), el => el.child(image(this.icon).size(18)))
        .child(div().flex_1().font_semibold().child("GigaCode"))
        .child(div().text_color(t.dim).child("Esc")))
      .child(this.argv
        ? h_flex().id("launch").items_center().h(32).px(10).rounded(6).cursor_pointer()
          .bg(t.solid).text_color(t.solid_foreground).hover(s => s.opacity(0.88))
          .on_click(start).child(div().flex_1().child("Start in a new tab")).child("Enter")
        : div().text_color(t.muted).child(this.message));
  }
}
