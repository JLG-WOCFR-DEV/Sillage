import { mount, View, WebView } from "nsh";

function App() {
  return (
    <View style={{ flex: 1, backgroundColor: "#06080c" }}>
      <WebView src="http://127.0.0.1:8731/" style={{ flex: 1 }} />
    </View>
  );
}

mount(App);
