# qiankun 微应用改造文档（手册原文）

> 来源：J:/兴唐/2026工作/创新攻坚/评审信息/qiankun微应用改造文档.docx。以下为随插件内置的手册原文整理，仅做标题格式转换与去重；手册中的默认密码、IP、账号等仅作示例，生产环境请按实际环境配置并修改默认口令。
## 前端微应用方案

### 主应用介绍

主应用代表着各业务应用中重合度高的功能模块（如分保相关、公共能力模块和业务通用模块），当业务应用中的模块复用度>2（被大于等于两个项目引用）时，就可以通知创新攻坚小组进行抽离方案制定。工作流程如下：
从上图中可以看出，一个功能模块被赋能，就代表着业务项目B如果对接能力共享平台，就具备了能力共享平台的所有的能力，减少前端的开发工作量。业务项目B又如何具备能力共享平台的能力呢？我们从前端的视角进行刨析。

#### 主应用技术栈

先来看主应用的技术栈，主应用的技术栈和微应用无关。主应用采用的技术栈如下：
脚本语言：React19；
UI框架：antd；
打包框架：vite；

#### 主应用具备的功能

目前具备上表功能，功能仍在拓展中。

#### 对接业务项目

对接的模式有两种，如下图所示。
第一种：前端在开发的时候，不想频繁打包，但是又需要和平台进行效果联调，或者使用平台的数据。这时候，只需要在能力共享平台的应用对接维护中将自己的前端地址配置上。接着进行菜单维护、授权操作即可访问。
第二种：系统上线后，需要新增功能，支持前端通过产物的形式进行上传，接着进行菜单维护、授权操作即可访问。
微应用的对接是有一定的改造成本的，但是对比开发工作，改造的工作可以忽略不计，改造的维度通常是打包的工具。如果要使用平台的已有能力，业务应用的前端需要进行打包工具结构上的改造。改造过程如下。

### 业务应用改造

#### Vue2项目改造

##### 项目描述

本次改造的示例为前端北京团队给北交学生开发用的前端框架。技术栈如下：
脚本语言：vue2（2.5.2）
UI框架：element ui（2.3.2）
打包框架：webpack（3.6.0）

##### 改造过程

拉取代码 git clone http://gitlab.cx.sdt.com/wangxinyu/vue-elementui-admin.git；
安装依赖，npm install;
执行2报错，安装缺少依赖babel-runtime和core-js，npm install core-js babel-runtime -S；
删除业务应用路由守卫，便于主应用进行路由控制；
安装qiankun的依赖，npm install qiankun；
在./src下新建public-path.js文件，设置动态qiankun环境，并在main.js中引用。内容如下。
if (window.__POWERED_BY_QIANKUN__) {
__webpack_public_path__ = window.__INJECTED_PUBLIC_PATH_BY_QIANKUN__;
}
接着再在main.js中添加业务应用的生命周期函数，代码如下：
// main.js
import Vue from 'vue'
import ElementUI from 'element-ui'
import 'element-ui/lib/theme-chalk/index.css'
import App from './App'
import router from './router'
import store from './vuex/store'
import './assets/icon/iconfont.css'
import './public-path'
import './assets/css/global.css'
import echarts from 'echarts'
import axios from 'axios'
Vue.prototype.$echarts = echarts
Vue.prototype.$axios = axios
Vue.use(ElementUI)
Vue.config.productionTip = false
// ====== 新增：创建响应式的 qiankun 全局 props 容器 ======
const qiankunProps = Vue.observable({})
// 提供一个全局方法或属性，方便组件访问
Vue.prototype.$qiankunProps = qiankunProps
// 计算高度
Vue.prototype.$comTabgetHeight = function (n) {
let clientHeight = window.innerHeight || document.documentElement.clientHeight
return clientHeight - n
}
// 过滤器
import * as custom from './utils/util'
Object.keys(custom).forEach(key => {
Vue.filter(key, custom[key])
})
let instance = null
function render(props = {}) {
const {container, onStateUpdate} = props
// 初始化 props
Object.assign(qiankunProps, props)
// 监听主应用状态变化（关键！）
if (onStateUpdate) {
onStateUpdate((newState) => {
console.log('[Vue2子应用] 主应用状态更新:', newState)
// 清空旧属性（可选，防止残留）
for (const key in qiankunProps) {
if (!(key in newState)) {
Vue.delete(qiankunProps, key)
}
}
// 设置新属性
for (const key in newState) {
Vue.set(qiankunProps, key, newState[key])
}
}, true)
}
instance = new Vue({
router,
store,
render: h => h(App)
}).$mount(container ? container.querySelector('#app') : '#app')
}
// 独立运行
if (!window.__POWERED_BY_QIANKUN__) {
render({})
}
// ====== qiankun 生命周期 ======
export async function bootstrap() {
console.log('[vue2] bootstraped')
}
export async function mount(props) {
console.log('[vue2] mount props:', props)
render(props)
}
export async function unmount() {
if (instance) {
instance.$destroy()
instance.$el.innerHTML = ''
instance = null
}
}
接下来给路由配置统一前缀，便于主应用控制路由。代码如下：
export default new Router({
base: window.__POWERED_BY_QIANKUN__ ? '/vue2' : '/', // 根据模式判断使用前缀
mode: "hash",  // 必须为hash模式，防止和后端接口混淆
routes: [...]
})
接下来配置打包参数，打开build/webpack.base.conf.js文件，修改output属性，如下所示：
output: {
path: config.build.assetsRoot,
filename: '[name].js',
library: 'MY_VUE2_APP',
libraryTarget: 'umd',
publicPath: process.env.NODE_ENV === 'production'
? config.build.assetsPublicPath
: config.dev.assetsPublicPath
}
修改build/webpack.dev.conf.js文件，增加跨域属性，如下所示：
headers: {
'Access-Control-Allow-Origin': '*',
'Access-Control-Allow-Credentials': 'true',
'Access-Control-Allow-Headers': '*',
'Access-Control-Allow-Methods': '*'
}
11. 执行npm run dev启动之后，在source下找到app.js，看编译后的app.js是否存在暴漏的周期函数，如果存在，即可实现业务应用和平台的对接。

**表格 1**

时间 | 版本 | 备注
20260112 | V1.0.0.0 | 初版，包含主应用介绍和vue2子应用改造

**表格 2**

功能序号 | 功能模块 | 子模块 | 具备的功能 | 三员归属 | 完成度 | 源自何处 | 备注
1 | 组织架构维护 | 机构管理 | 展示机构树，针对机构的增删改查 | 系统管理员 |  | 分保 |
2 | 组织架构维护 | 岗位管理 | 展示各机构岗位，针对岗位的增删改查 | 系统管理员 |  | 分保 |
3 | 组织架构维护 | 人员管理 | 展示各机构人员，针对人员进行增删改查 | 系统管理员 |  | 分保 |
4 | 系统数据维护 | 字典管理 | 针对字典数据进行维护 | 系统管理员 |  | 分保 |
5 | 系统数据维护 | 系统参数管理 | 针对系统参数进行维护 | 系统管理员 |  | 分保 |
6 | 系统数据维护 | 菜单维护 | 针对系统菜单进行维护 | 系统管理员 |  | 分保 |
7 | 系统功能维护 | 应用对接管理 | 能便捷的对接业务应用，生成对应的拓扑图，能对业务应用进行状态控制 | 系统管理员 |  |  |
8 | 系统功能维护 | 文件管理 | 作为统一文件存储中心 | 系统管理员 |  |  |
9 | 系统功能维护 | 定时任务管理 | 管理系统中的定时任务，提供任务调度功能 | 系统管理员 |  |  |
10 | 授权维护 | 角色类型管理 | 针对角色类型进行维护，并能进行菜单和接口的授权操作 | 授权管理员 |  | 分保 |
11 | 授权维护 | 角色管理 | 针对角色进行维护，并能进行菜单和接口的授权操作（资源展示范围受角色类型限制） | 授权管理员 |  | 分保 |
12 | 授权维护 | 关键操作定义 | 对系统中的接口进行关键操作定义和模板定义 | 授权管理员 |  |  |
13 | 授权维护 | 账号维护 | 展示系统张浩，针对账号进行（解除）授权、启（停）用、维护 | 授权管理员 |  | 分保 |
14 | 关键操作授权 | 授权列表 | 对系统中需要审批的关键操作进行授权 | 授权管理员 |  | 分保 |
15 | 审计相关 | 审计功能点定义 | 定义系统中的审计功能点 | 审计管理员 |  |  |
16 | 审计相关 | 审计日志列表 | 查看审计日志，并能对审计日志进行验签和审计 | 授权管理员/审计管理员 |  | 分保 |
