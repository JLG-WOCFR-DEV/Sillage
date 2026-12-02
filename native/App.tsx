import { mount, Text, View, WebView } from "nsh";
import { TitleBar } from "nsh/base";
import { Window } from "nsh/desktop";

// The system title bar is hidden: Sillage draws its own dark bar, which still
// moves the window and leaves room for the system's window controls.
function App() {
  return (
    <Window id="main" title="Sillage · Laboratoire de fluides" titleBar={{ style: "hidden", height: 34 }}
      defaultSize={{ width: 1280, height: 900 }} restoreBounds>
      <View style={{ flex: 1, backgroundColor: "#06080c" }}>
        <TitleBar style={{ backgroundColor: "#0b0d12", borderBottomWidth: 1, borderColor: "#ffffff1c", alignItems: "center", gap: 9, paddingLeft: 14 }}>
          <Text style={{ color: "#e7e8d8", fontSize: 15 }}>∿</Text>
          <Text style={{ color: "#f7f5f0", fontSize: 13, fontWeight: "600" }}>Sillage</Text>
          <Text style={{ color: "#8f9196", fontSize: 12 }}>Laboratoire de fluides · WebGPU</Text>
        </TitleBar>
        <WebView src="http://127.0.0.1:8731/" style={{ flex: 1 }} />
      </View>
    </Window>
  );
}

mount(App);
